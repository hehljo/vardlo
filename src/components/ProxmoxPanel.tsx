import { useCallback, useEffect, useState } from "react"
import {
  api,
  fmtMb,
  type AddonState,
  type ProxmoxAddonState,
  type ProxmoxGuest,
  type ProxmoxStatusResponse,
  type ProxmoxTileData,
} from "@/lib/api"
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
  ChevronRight,
  Cpu,
  HardDrive,
  Loader2,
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
  const down = !tile.reachable
  return (
    <Card
      className={cn("transition-colors", !disabled && "cursor-pointer hover:bg-accent/40", down && "border-error/40")}
      onClick={() => { if (!disabled) onOpen() }}
    >
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <Boxes className="h-4 w-4" />
          <span>Proxmox</span>
          {tile.summary && (
            <Badge variant={tile.summary.running > 0 ? "ok" : "secondary"} className="tabular-nums">
              {tile.summary.running}/{tile.summary.total} aktiv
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
              <div className="font-medium text-error">Nicht erreichbar</div>
              <div className="mt-0.5 text-xs text-muted-foreground">{tile.error}</div>
            </div>
          </div>
        ) : (
          <>
            {tile.mem && (
              <>
                <Meter label="RAM" usedMb={tile.mem.ramUsedMb} totalMb={tile.mem.ramTotalMb} warn={75} crit={90} />
                {tile.mem.swapTotalMb > 0 && (
                  <Meter label="Swap" usedMb={tile.mem.swapUsedMb} totalMb={tile.mem.swapTotalMb} warn={50} crit={80} />
                )}
              </>
            )}
            {tile.cpu && (
              <Meter
                label={`CPU (${tile.cpu.cores}×)`}
                usedMb={tile.cpu.busyPct ?? 0}
                totalMb={100}
                warn={75}
                crit={90}
                hint={`Load ${tile.cpu.load1.toFixed(2)}`}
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

export function ProxmoxView({ onAddonChange }: { onAddonChange: (patch: Partial<AddonState>) => void }) {
  const [data, setData] = useState<ProxmoxStatusResponse | null>(null)
  const [filter, setFilter] = useState<"all" | "running" | "stopped">("all")
  const [busy, setBusy] = useState(true)
  const [err, setErr] = useState("")
  const [toast, setToast] = useState("")
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [pendingAction, setPendingAction] = useState<{ guest: ProxmoxGuest; action: "start" | "shutdown" | "reboot" } | null>(null)
  const [acting, setActing] = useState(false)

  const notify = useCallback((msg: string) => {
    setToast(msg)
    setTimeout(() => setToast((cur) => (cur === msg ? "" : cur)), 3500)
  }, [])

  const load = useCallback(async (force = false) => {
    setBusy(true)
    setErr("")
    try {
      const res = await api.proxmox(force)
      setData(res)
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Abruf fehlgeschlagen")
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    api.proxmox(false)
      .then((res) => {
        if (active) setData(res)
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
  }, [])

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
      const verb = { start: "gestartet", shutdown: "heruntergefahren", reboot: "neu gestartet" }[action]
      setPendingAction(null)
      notify(`${guest.name} (${guest.vmid}) ${verb}`)
      await load(true)
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Aktion fehlgeschlagen")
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

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold">Proxmox</h1>
          <p className="text-xs text-muted-foreground">
            {data?.pveHost ? `${data.pveHost}${data.pveVersion ? ` · ${data.pveVersion}` : ""}` : "Virtualisierung & Container-Host"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => setSettingsOpen(true)}>
            <SlidersHorizontal /> Modul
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

      {(err || (data && !data.reachable && data.enabled)) && (
        <Card className="border-error/40">
          <CardContent className="flex gap-2 pt-4 text-sm">
            <AlertTriangle className="h-4 w-4 shrink-0 text-error" />
            {err || data?.error || "Proxmox nicht erreichbar"}
          </CardContent>
        </Card>
      )}

      {data && !data.enabled && (
        <Card>
          <CardContent className="space-y-3 pt-4">
            <p className="text-sm text-muted-foreground">
              Das Proxmox-Modul ist aktuell deaktiviert.
            </p>
            {!data.lockedOff && (
              <Button size="sm" onClick={() => setSettingsOpen(true)}>
                <SlidersHorizontal /> Proxmox konfigurieren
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
                  <Cpu className="h-4 w-4" /> Node {data.nodes?.[0]?.node || "pve"}
                  {data.nodes?.[0]?.uptimeSec ? (
                    <Badge variant="outline">Laufzeit {fmtUptime(data.nodes[0].uptimeSec)}</Badge>
                  ) : null}
                </>
              )}
            >
              <Meter label="RAM" usedMb={data.mem.ramUsedMb} totalMb={data.mem.ramTotalMb} warn={75} crit={90} />
              {data.mem.swapTotalMb > 0 && (
                <Meter label="Swap" usedMb={data.mem.swapUsedMb} totalMb={data.mem.swapTotalMb} warn={50} crit={80} />
              )}
              {data.cpu && (
                <Meter
                  label={`CPU (${data.cpu.cores} Kerne)`}
                  usedMb={data.cpu.busyPct ?? 0}
                  totalMb={100}
                  warn={75}
                  crit={90}
                  hint={`Load ${data.cpu.load1.toFixed(2)} / ${data.cpu.load5.toFixed(2)}`}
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
              title={<><HardDrive className="h-4 w-4" /> Speicher ({data.storages!.length})</>}
            >
              {data.storages!.map((st) => (
                <Meter
                  key={st.id}
                  label={st.storage}
                  hint={`${st.plugin}${st.shared ? " · geteilt" : ""}`}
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
                Alle ({data.summary?.total ?? 0})
              </Button>
              <Button size="sm" variant={filter === "running" ? "default" : "outline"} onClick={() => setFilter("running")}>
                Laufend ({data.summary?.running ?? 0})
              </Button>
              <Button size="sm" variant={filter === "stopped" ? "default" : "outline"} onClick={() => setFilter("stopped")}>
                Gestoppt ({data.summary?.stopped ?? 0})
              </Button>
            </div>
          </div>

          <div className="grid gap-2.5">
            {guests.map((g) => (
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
                      {g.running ? "läuft" : "gestoppt"}
                    </Badge>
                    <Badge variant="outline" className="font-mono">
                      {g.type.toUpperCase()} {g.vmid}
                    </Badge>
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
                    <Meter label={`CPU (${g.maxCpu}×)`} usedMb={g.cpuPct} totalMb={100} warn={75} crit={90} unit="percent" />
                    <Meter label="RAM" usedMb={g.memUsedMb} totalMb={g.memTotalMb} warn={80} crit={92} />
                    <Meter label="Disk" usedMb={g.diskUsedMb} totalMb={g.diskTotalMb} warn={80} crit={92} />
                  </div>
                ) : (
                  <div className="text-xs text-muted-foreground">
                    Zugewiesen: {g.maxCpu} vCPU · {fmtMb(g.memTotalMb)} RAM · {fmtMb(g.diskTotalMb)} Disk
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
                        <Play /> Starten
                      </Button>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setPendingAction({ guest: g, action: "reboot" })}
                        >
                          <RotateCw /> Neustart
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setPendingAction({ guest: g, action: "shutdown" })}
                        >
                          <Power /> Herunterfahren
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </CollapsibleCard>
            ))}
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
                  ? "Soll diese Instanz jetzt auf dem Proxmox-Node gestartet werden?"
                  : pendingAction.action === "reboot"
                    ? "Soll diese Instanz sauber neu gestartet werden?"
                    : "Soll diese Instanz sauber heruntergefahren werden?"}
              </DialogDescription>
            </DialogHeader>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setPendingAction(null)} disabled={acting}>
                Abbrechen
              </Button>
              <Button
                variant={pendingAction.action === "shutdown" ? "destructive" : "default"}
                onClick={runGuestAction}
                disabled={acting}
              >
                {acting && <Loader2 className="animate-spin" />} Bestätigen
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {settingsOpen && (
        <ProxmoxSettingsDialog
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          onSaved={(next) => {
            setSettingsOpen(false)
            onAddonChange({ proxmox: next })
            notify("Proxmox-Konfiguration gespeichert")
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
        if (active) setErr(e instanceof Error ? e.message : "Konnte Einstellungen nicht laden")
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [open])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErr("")
    setBusy(true)
    try {
      const r = await api.proxmoxConfig({ enabled, host, user, allowActions })
      onSaved(r.config)
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Speichern fehlgeschlagen")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Proxmox-Modul konfigurieren</DialogTitle>
          <DialogDescription>
            Verbindet sich bei Abruf per SSH (`pvesh`) mit deinem Proxmox-Node — kein Dauer-Polling.
          </DialogDescription>
        </DialogHeader>
        {loading ? (
          <Loader2 className="mx-auto my-4 h-5 w-5 animate-spin text-muted-foreground" />
        ) : (
          <form onSubmit={submit} className="space-y-3">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={enabled} disabled={lockedOff} onCheckedChange={(v) => setEnabled(Boolean(v))} />
              <span>Proxmox-Modul in {BRAND.brandName} aktivieren</span>
            </label>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Host / Tailscale-IP</label>
              <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="z.B. 100.64.0.10 oder proxmox" />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">SSH-Benutzer</label>
              <Input value={user} onChange={(e) => setUser(e.target.value)} placeholder="root" />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={allowActions} onCheckedChange={(v) => setAllowActions(Boolean(v))} />
              <span>Start / Neustart / Herunterfahren im Browser erlauben</span>
            </label>
            {err && <p className="text-xs text-error">{err}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Abbrechen</Button>
              <Button type="submit" disabled={busy || lockedOff}>
                {busy && <Loader2 className="animate-spin" />} Speichern
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
