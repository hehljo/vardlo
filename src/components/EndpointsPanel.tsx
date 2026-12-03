import { useEffect, useState } from "react"
import { api, fmtMb, type EndpointConfig, type EndpointKind, type TailscalePeer } from "@/lib/api"
import { useI18n, type TranslationKey } from "@/i18n/core"
import { BRAND } from "@/lib/brand"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { AlertTriangle, Check, Copy, Cpu, Laptop, Loader2, Monitor, PlugZap, Server, Trash2 } from "lucide-react"

type CustomKind = "linux" | "raspberry" | "macos" | "windows"

const KIND_LABEL_KEY: Record<EndpointKind, TranslationKey> = {
  vps: "endpoints.kindVpsLocal",
  diskstation: "endpoints.kindDiskstation",
  linux: "endpoints.kindLinux",
  raspberry: "endpoints.kindRaspberry",
  macos: "endpoints.kindMacos",
  windows: "endpoints.kindWindows",
}

function guessKindFromOs(os: string): CustomKind {
  const s = os.toLowerCase()
  if (s.includes("windows")) return "windows"
  if (s.includes("macos") || s.includes("darwin")) return "macos"
  return "linux"
}

export function EndpointSettingsDialog({
  open,
  onOpenChange,
  endpoint,
  existingHosts = [],
  onSaved,
  onDeleted,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  endpoint: EndpointConfig | null // null = neuen Endpunkt anlegen
  existingHosts?: string[]
  onSaved: (ep: EndpointConfig) => void
  onDeleted?: (id: string) => void
}) {
  const { t, intlLocale } = useI18n()
  const isNew = !endpoint
  const isBuiltin = Boolean(endpoint?.builtin)
  const isLocal = endpoint?.transport === "local"

  const initialKind: CustomKind = endpoint?.kind === "raspberry"
    ? "raspberry"
    : endpoint?.kind === "macos"
      ? "macos"
      : endpoint?.kind === "windows"
        ? "windows"
        : "linux"

  const [kind, setKind] = useState<CustomKind>(initialKind)
  const [name, setName] = useState(endpoint?.name || "")
  const [host, setHost] = useState(endpoint?.host || "")
  const [user, setUser] = useState(endpoint?.user || "root")
  const [port, setPort] = useState(String(endpoint?.port || 22))
  const [rootDir, setRootDir] = useState(endpoint?.rootDir || "/")
  const [enabled, setEnabled] = useState(endpoint ? endpoint.enabled : true)
  const [allowActions, setAllowActions] = useState(endpoint ? endpoint.allowActions : true)

  const [peers, setPeers] = useState<TailscalePeer[]>([])
  const [peersAvailable, setPeersAvailable] = useState(false)
  const [peersLoading, setPeersLoading] = useState(isNew)
  const [copiedSsh, setCopiedSsh] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<Awaited<ReturnType<typeof api.testEndpoint>> | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState("")

  useEffect(() => {
    if (!open || !isNew) return
    let active = true
    api.tailscalePeers()
      .then((r) => {
        if (!active) return
        setPeersAvailable(r.available)
        setPeers(r.peers)
      })
      .catch(() => {
        if (!active) return
        setPeersAvailable(false)
        setPeers([])
      })
      .finally(() => {
        if (active) setPeersLoading(false)
      })
    return () => { active = false }
  }, [open, isNew])

  const sshCopyCmd = host.trim() && kind !== "windows"
    ? `ssh-copy-id ${Number(port) && Number(port) !== 22 ? `-p ${Number(port)} ` : ""}${user.trim() || "root"}@${host.trim()}`
    : ""

  const copySshHint = async () => {
    if (!sshCopyCmd) return
    try {
      await navigator.clipboard.writeText(sshCopyCmd)
      setCopiedSsh(true)
      setTimeout(() => setCopiedSsh(false), 1800)
    } catch { /* Clipboard optional */ }
  }

  const runTestFor = async (targetHost: string, targetUser: string, targetPort: number, targetKind: EndpointKind | "auto") => {
    setErr("")
    setTestResult(null)
    setTesting(true)
    try {
      const res = await api.testEndpoint({
        kind: targetKind,
        host: targetHost,
        user: targetUser.trim() || "root",
        port: targetPort || 22,
      })
      setTestResult(res)
      if (res.ok && res.detectedKind && !isBuiltin) {
        const dk = res.detectedKind
        if (dk === "linux" || dk === "raspberry" || dk === "macos" || dk === "windows") {
          setKind(dk)
          if (dk === "windows") setAllowActions(false)
        }
      }
      if (res.ok && res.detectedName && !name.trim()) {
        setName(res.detectedName)
      }
      if (res.ok && res.detectedRootDir && (rootDir === "/" || rootDir === "C:\\")) {
        setRootDir(res.detectedRootDir)
      }
    } catch (ex) {
      setTestResult({ ok: false, error: ex instanceof Error ? ex.message : t("endpoints.testFailed") })
    } finally {
      setTesting(false)
    }
  }

  const pickPeer = (p: TailscalePeer) => {
    const guessed = guessKindFromOs(p.os)
    const nextHost = p.ip || p.hostName
    const nextUser = guessed === "linux" && (!user.trim() || user === "pi") ? "root" : user
    setKind(guessed)
    if (!name.trim()) setName(p.hostName)
    setHost(nextHost)
    if (nextUser !== user) setUser(nextUser)
    if (guessed === "windows") {
      if (rootDir === "/") setRootDir("C:\\")
      setAllowActions(false)
    } else if (rootDir === "C:\\") {
      setRootDir("/")
    }
    setTestResult(null)
    if (p.online && p.tailscaleSsh) {
      void runTestFor(nextHost, nextUser, Number(port) || 22, "auto")
    }
  }

  const runConnectionTest = async () => {
    await runTestFor(host, user, Number(port) || 22, isBuiltin ? endpoint!.kind : "auto")
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErr("")
    setBusy(true)
    try {
      const portNum = Number(port) || 22
      if (isNew) {
        const res = await api.createEndpoint({
          name,
          kind,
          host,
          user,
          port: portNum,
          rootDir,
          enabled,
          allowActions: kind === "windows" ? false : allowActions,
        })
        onSaved(res.endpoint)
      } else {
        const patch = isLocal
          ? { name, rootDir, enabled, allowActions }
          : {
              name,
              ...(isBuiltin ? {} : { kind }),
              host,
              user,
              port: portNum,
              rootDir,
              enabled,
              allowActions: kind === "windows" && !isBuiltin ? false : allowActions,
            }
        const res = await api.updateEndpoint(endpoint.id, patch)
        onSaved(res.endpoint)
      }
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : t("common.saveFailed"))
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!endpoint || isBuiltin) return
    setErr("")
    setBusy(true)
    try {
      await api.deleteEndpoint(endpoint.id)
      onDeleted?.(endpoint.id)
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : t("endpoints.removeFailed"))
    } finally {
      setBusy(false)
    }
  }

  const existingSet = new Set(existingHosts.map((h) => h.toLowerCase()))
  const desktopPeers = peers.filter((p) => {
    const os = p.os.toLowerCase()
    return os === "linux" || os === "windows" || os === "macos" || os === "darwin" || p.online
  })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {isNew ? t("endpoints.titleAdd") : t("endpoints.titleEdit", { name: endpoint.name })}
          </DialogTitle>
          <DialogDescription>
            {isLocal ? t("endpoints.descLocal") : t("endpoints.descRemote")}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-3">
          {isNew && peersLoading && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("endpoints.searchingPeers")}
            </div>
          )}

          {isNew && peersAvailable && desktopPeers.length > 0 && (
            <div className="space-y-1.5 rounded-lg border p-2.5">
              <div className="text-xs font-medium text-muted-foreground">
                {t("endpoints.pickFromTailnet")}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {desktopPeers.slice(0, 14).map((p) => {
                  const alreadyAdded = existingSet.has(p.ip.toLowerCase()) || existingSet.has(p.hostName.toLowerCase())
                  return (
                    <Button
                      key={p.hostName + p.ip}
                      type="button"
                      size="sm"
                      variant={host === p.ip || host === p.hostName ? "default" : "outline"}
                      className="h-7 gap-1 px-2 text-xs"
                      onClick={() => pickPeer(p)}
                    >
                      <span className={cn("h-1.5 w-1.5 rounded-full", p.online ? "bg-success" : "bg-muted-foreground/50")} />
                      <span>{p.hostName}</span>
                      {p.os && <span className="opacity-65">({p.os})</span>}
                      {alreadyAdded && <Badge variant="secondary" className="ml-0.5 px-1 py-0 text-[10px]">{t("endpoints.peerActive")}</Badge>}
                    </Button>
                  )
                })}
              </div>
            </div>
          )}

          {!isLocal && (
            <>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">{t("endpoints.hostLabel")}</label>
                <Input
                  value={host}
                  onChange={(e) => { setHost(e.target.value); setTestResult(null) }}
                  placeholder={t("endpoints.hostPlaceholder")}
                  required={enabled}
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2 space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">{t("endpoints.sshUserLabel")}</label>
                  <Input
                    value={user}
                    onChange={(e) => { setUser(e.target.value); setTestResult(null) }}
                    placeholder={"root"}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">{t("endpoints.portLabel")}</label>
                  <Input
                    type="number"
                    min={1}
                    max={65535}
                    value={port}
                    onChange={(e) => { setPort(e.target.value); setTestResult(null) }}
                  />
                </div>
              </div>
              <p className="text-[11px] text-muted-foreground">
                {t("endpoints.sshUserHintPre")} <code className="font-mono">{"root"}</code> {t("endpoints.sshUserHintPost")}
              </p>

              <div className="space-y-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={testing || busy || !host.trim()}
                  onClick={runConnectionTest}
                >
                  {testing ? <Loader2 className="animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
                  {testing ? t("endpoints.testingConnection") : t("endpoints.testConnection")}
                </Button>
                {testResult && (
                  <div className={cn(
                    "rounded-lg border px-3 py-2 text-xs",
                    testResult.ok
                      ? "border-success/40 bg-success/10 text-success"
                      : "border-error/40 bg-error/10 text-error"
                  )}>
                    {testResult.ok && testResult.summary ? (
                      <div className="flex items-start gap-2">
                        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <div className="min-w-0">
                          <div className="font-medium">
                            {t("endpoints.connected")}
                            {testResult.tookMs != null ? ` (${(testResult.tookMs / 1000).toFixed(1)} s)` : ""}
                            {testResult.detectedKind
                              ? t("endpoints.detected", { kind: t(KIND_LABEL_KEY[testResult.detectedKind]) || testResult.detectedKind })
                              : ""}
                          </div>
                          <div className="mt-0.5 text-[11px] opacity-90">
                            {[
                              testResult.summary.hostname,
                              testResult.summary.model || testResult.summary.os,
                              testResult.summary.cores ? t("common.cores", { count: testResult.summary.cores }) : "",
                              testResult.summary.ramTotalMb
                                ? t("endpoints.ramWithAmount", { ram: fmtMb(testResult.summary.ramTotalMb, intlLocale) })
                                : "",
                              testResult.summary.tempC != null ? `${testResult.summary.tempC} °C` : "",
                            ].filter(Boolean).join(" · ")}
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <div className="min-w-0 break-words">{testResult.error || t("endpoints.connectionFailed")}</div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}

          {!isBuiltin && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">{t("endpoints.deviceTypeLabel")}</label>
              <div className="grid grid-cols-2 gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant={kind === "linux" ? "default" : "outline"}
                  onClick={() => setKind("linux")}
                >
                  <Server className="h-3.5 w-3.5" /> {t("endpoints.kindLinux")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={kind === "raspberry" ? "default" : "outline"}
                  onClick={() => setKind("raspberry")}
                >
                  <Cpu className="h-3.5 w-3.5" /> {t("common.raspberryPi")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={kind === "macos" ? "default" : "outline"}
                  onClick={() => setKind("macos")}
                >
                  <Laptop className="h-3.5 w-3.5" /> {t("common.macos")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={kind === "windows" ? "default" : "outline"}
                  onClick={() => {
                    setKind("windows")
                    if (rootDir === "/") setRootDir("C:\\")
                    setAllowActions(false)
                  }}
                >
                  <Monitor className="h-3.5 w-3.5" /> {t("common.windows")}
                </Button>
              </div>
            </div>
          )}

          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">{t("endpoints.displayNameLabel")}</label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("endpoints.displayNamePlaceholder")}
              required
            />
          </div>

          {kind !== "windows" && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">{t("endpoints.startPathLabel")}</label>
              <Input
                value={rootDir}
                onChange={(e) => setRootDir(e.target.value)}
                placeholder={endpoint?.id === "ds" ? "/volume1" : "/"}
              />
            </div>
          )}

          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={enabled}
              disabled={Boolean(endpoint?.lockedOff)}
              onCheckedChange={(v) => setEnabled(Boolean(v))}
            />
            <span>{t("endpoints.enableInBrand", { brand: BRAND.brandName })}</span>
          </label>

          {kind !== "windows" && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={allowActions} onCheckedChange={(v) => setAllowActions(Boolean(v))} />
              <span>{t("endpoints.allowBrowserActions")}</span>
            </label>
          )}

          {!isLocal && sshCopyCmd && (
            <div className="rounded-lg bg-secondary/50 p-2.5 text-xs">
              <div className="mb-1 text-muted-foreground">
                {t("endpoints.sshCopyHint")}
              </div>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate font-mono">{sshCopyCmd}</code>
                <Button type="button" size="sm" variant="outline" className="h-7 shrink-0 px-2" onClick={copySshHint}>
                  {copiedSsh ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                </Button>
              </div>
            </div>
          )}

          {err && <p className="text-xs text-error">{err}</p>}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div>
              {!isNew && !isBuiltin && (
                confirmDelete ? (
                  <div className="flex items-center gap-1.5">
                    <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={remove}>
                      {t("common.removeConfirm")}
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                      {t("common.no")}
                    </Button>
                  </div>
                ) : (
                  <Button type="button" size="sm" variant="ghost" className="text-error" onClick={() => setConfirmDelete(true)}>
                    <Trash2 className="h-3.5 w-3.5" /> {t("common.remove")}
                  </Button>
                )
              )}
            </div>
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
              <Button type="submit" disabled={busy || Boolean(endpoint?.lockedOff)}>
                {busy && <Loader2 className="animate-spin" />} {isNew ? t("endpoints.add") : t("common.save")}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
