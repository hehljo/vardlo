// Zugriff aufs Backend. Ein Ort fuer alle Aufrufe, damit ein
// 401 (Sitzung abgelaufen) nicht an zwoelf Stellen einzeln behandelt wird.
// Bewusst importfrei gehalten, damit Node-Gates (test_auth_error_handling_and_meta_gate)
// parseErrorResponse direkt ausführen können; aktive Sprache wird über configureApiLocale injiziert.

type ApiMessageKey =
  | "auth.noResponse"
  | "auth.streamAborted"
  | "auth.sessionExpired"
  | "auth.rateLimited"
  | "auth.httpError"

const DEFAULT_API_MESSAGES: Record<ApiMessageKey, string> = {
  "auth.noResponse": "Keine Antwort vom Server",
  "auth.streamAborted": "Streaming-Antwort abgebrochen",
  "auth.sessionExpired": "Sitzung abgelaufen",
  "auth.rateLimited": "Zu viele Versuche. Bitte kurz warten.",
  "auth.httpError": "HTTP {status}",
}

type ApiTranslator = (key: ApiMessageKey, vars?: Record<string, string | number>) => string

let activeApiIntlLocale = "de-DE"
let activeApiTranslate: ApiTranslator = (key, vars) => {
  const tpl = DEFAULT_API_MESSAGES[key]
  if (!vars) return tpl
  return tpl.replace(/\{(\w+)\}/g, (_, k: string) => (vars[k] == null ? "" : String(vars[k])))
}

export function configureApiLocale(intlLocale: string, translator: ApiTranslator): void {
  activeApiIntlLocale = intlLocale
  activeApiTranslate = translator
}

function getActiveIntlLocale(): string {
  return activeApiIntlLocale
}

function translateApi(key: ApiMessageKey, vars?: Record<string, string | number>): string {
  return activeApiTranslate(key, vars)
}

export type Mem = {
  ramTotalMb: number
  ramUsedMb: number
  ramAvailMb: number
  swapTotalMb: number
  swapUsedMb: number
}

export type Cpu = { cores: number; busyPct?: number; load1: number; load5: number; load15: number }

export type Group = { swapMb: number; rssMb: number; count: number }

export type Volume = { device: string; mount: string; usedMb: number; totalMb: number; pct: number }

export type AiTool = "agy" | "claude" | "codex"

export type AiWindow = {
  used_percent: number
  reset_at: string | null
  reset_minutes: number | null
  reset_label: string
  window_minutes?: number | null
  active_window?: boolean
}

export type AiPool = {
  "5h"?: AiWindow | null
  weekly?: AiWindow | null
}

export type AiSession = {
  tool: AiTool
  account: string
  profile?: string
  pid: number
  pane_id?: string
  tab_id?: string
  workspace_id?: string
  tmux_pane?: string
  cwd?: string
  model?: string
  title?: string
  status?: string
  subagent?: boolean
}

export type AiAccount = {
  tool: AiTool
  name: string
  cli_cmd: string
  start_cmd: string
  enabled: boolean
  active: boolean
  available?: boolean
  exhausted?: boolean
  status: string
  status_label: string
  email: string
  plan: string
  note: string
  default_model: string
  default_effort: string
  allowed_models: string[]
  pools: Record<string, AiPool>
  running_sessions?: AiSession[]
  credit_balance?: string | number | null
  available_reset_credits?: number | null
  error?: string
}

export type AiRecommendation = {
  name: string
  cli_cmd: string
  start_cmd: string
  used_5h: number
  used_7d: number
}

export type AiConfig = {
  addon_enabled: boolean
  include_default: boolean
  cache_ttl_sec: number
  thresholds: { warn_5h: number; crit_5h: number; warn_7d: number; crit_7d: number }
  model_hints?: Record<AiTool, string[]>
  herdr_available?: boolean
  workspaces?: { workspace_id: string; label: string; focused: boolean }[]
}

export type CodexResetTimelineEvent = {
  id: string
  date: string
  type: string
  group: string
  summary: string
  url: string | null
  announced_at: string | null
  observed_at: string | null
  source_label: string | null
  confirmed: boolean
  banked_grant: boolean
  banked_state: string | null
}

export type CodexResetSurface = {
  id: string
  label: string
  status: string
}

export type CodexResetStatus = {
  available: boolean
  stale?: boolean
  source: string
  fetched_at?: string
  error?: string
  updated_at?: string | null
  last_reset_at?: string | null
  age_days?: number | null
  probabilities?: {
    h24: number
    h48: number
    range_24h?: [number, number] | null
    range_48h?: [number, number] | null
  }
  confidence?: string
  confidence_note?: string | null
  time_window?: { label: string; timezone: string } | null
  cadence?: {
    recent_median_days: number | null
    recent_sample: number | null
    weighted_mean_days: number | null
    accelerating: boolean
  } | null
  wait_comparison?: {
    wait_days: number | null
    median_days: number | null
    mean_days: number | null
    longest_days: number | null
    shorter_share: number | null
  } | null
  signal?: {
    state: string
    active_watch: boolean
    watch_target_at: string | null
    watch_window_label: string | null
    latest_alert?: {
      id: string
      kind: string
      state: string
      source_at: string | null
      summary: string
      observation_message: string | null
      observed_at: string | null
      url: string | null
    } | null
    context_note?: string | null
  }
  service_status?: {
    indicator: string
    description: string
    degraded: boolean
    checked_at: string | null
    active_incident?: {
      name: string
      status: string | null
      url: string | null
    } | null
    surfaces: CodexResetSurface[]
  } | null
  timeline?: CodexResetTimelineEvent[]
}

export type ClaudeBankedReset = {
  id: string
  date: string
  scope: string | null
  usable_until: string | null
  active: boolean
  url: string | null
}

export type ClaudeResetTimelineEvent = {
  id: string
  date: string
  kind: string
  reset_type: string | null
  usable_until: string | null
  scope: string | null
  account: string | null
  note: string
  url: string | null
  verification: string
}

export type ClaudeResetStatus = {
  available: boolean
  stale?: boolean
  source: string
  fetched_at?: string
  error?: string
  last_reset_at?: string | null
  last_reset_type?: string | null
  last_reset_scope?: string | null
  last_reset_usable_until?: string | null
  last_reset_active_banked?: boolean
  last_reset_url?: string | null
  last_reset_all_users_at?: string | null
  last_reset_all_users_url?: string | null
  days_since_last_reset?: number | null
  stats?: {
    reset_count: number | null
    banked_reset_count: number | null
    policy_change_count: number | null
    mean_gap_days: number | null
    longest_gap_days: number | null
  }
  banked_resets?: ClaudeBankedReset[]
  detector_status?: string | null
  timeline?: ClaudeResetTimelineEvent[]
}

export type AiStatusResponse = {
  enabled: boolean
  lockedOff?: boolean
  ts?: string
  config?: AiConfig
  tools: Record<AiTool, AiAccount[]>
  recommendations: Record<AiTool, AiRecommendation | null>
  sessions?: AiSession[]
  codex_reset?: CodexResetStatus
  claude_reset?: ClaudeResetStatus
}

export type ProxmoxAddonState = {
  enabled: boolean
  lockedOff?: boolean
  host: string
  user: string
  allowActions: boolean
}

export type EndpointKind = "vps" | "diskstation" | "linux" | "raspberry" | "macos" | "windows"

export type EndpointConfig = {
  id: string
  name: string
  kind: EndpointKind
  transport: "local" | "ssh"
  host: string
  user: string
  port: number
  rootDir: string
  enabled: boolean
  allowActions: boolean
  builtin: boolean
  lockedOff?: boolean
}

export type TailscalePeer = {
  id: string
  hostName: string
  dnsName: string
  ip: string
  os: string
  online: boolean
  tailscaleSsh?: boolean
}

export type ThrottledInfo = {
  raw: string
  undervoltageNow: boolean
  freqCappedNow: boolean
  throttledNow: boolean
  softTempLimitNow: boolean
  undervoltagePast: boolean
  throttledPast: boolean
  anyNow: boolean
}

export type RemoteMeta = {
  arch?: string
  hostname?: string
  uptimeSec?: number
  model?: string
  os?: string
  tempC?: number | null
  throttled?: ThrottledInfo | null
}

export type TileId = "vps" | "ds" | "proxmox" | "ai" | "wol" | `host:${string}`

export type DashboardLayout = {
  order: TileId[]
  wide: TileId[]
  hidden: TileId[]
  cards?: Record<string, boolean>
}

export type Snippet = {
  id: string
  title: string
  code: string
  updatedAt: string
}

export type AddonState = {
  aiAccounts: { enabled: boolean; lockedOff?: boolean }
  proxmox?: ProxmoxAddonState
  endpoints?: EndpointConfig[]
}

export type ProxmoxGuest = {
  id: string
  vmid: number
  name: string
  type: "lxc" | "qemu"
  node: string
  status: string
  running: boolean
  template: boolean
  tags: string[]
  cpuPct: number
  maxCpu: number
  memUsedMb: number
  memTotalMb: number
  diskUsedMb: number
  diskTotalMb: number
  uptimeSec: number
}

export type ProxmoxStorage = {
  id: string
  storage: string
  node: string
  plugin: string
  shared: boolean
  status: string
  content: string
  usedMb: number
  totalMb: number
  pct: number
}

export type ProxmoxTileData = {
  host: "proxmox"
  enabled: boolean
  reachable: boolean
  error?: string
  ts?: number
  pveHost?: string
  pveVersion?: string
  mem?: Mem
  cpu?: Cpu
  volumes?: Volume[] | null
  summary?: { total: number; running: number; stopped: number; lxc: number; qemu: number } | null
}

export type ProxmoxStatusResponse = ProxmoxTileData & {
  lockedOff?: boolean
  allowActions?: boolean
  nodes?: {
    node: string
    status: string
    cpuPct: number
    cores: number
    memUsedMb: number
    memTotalMb: number
    diskUsedMb: number
    diskTotalMb: number
    uptimeSec: number
  }[]
  storages?: ProxmoxStorage[]
  guests?: ProxmoxGuest[]
}

export type ManagedAppService = {
  name: string
  containerName: string
  image: string
  running: boolean
  pinMode: "floating" | "version-tag" | "digest" | "local"
  currentVersion: string
  availableVersion: string
  updateAvailable: boolean
  checkError: string
  urls?: string[]
}

export type ManagedApp = {
  id: string
  hostId?: string
  hostName?: string
  vmid?: number
  guestName?: string
  guestRunning?: boolean
  name: string
  sourceType: "docker-compose" | "docker-container" | "helper-script" | "helper-self-update" | "helper-os"
  slug?: string
  composeFiles?: string[]
  urls?: string[]
  running: boolean
  currentVersion: string
  availableVersion: string
  updateAvailable: boolean
  updateSupported: boolean
  updateNote: string
  checkError: string
  services?: ManagedAppService[]
}

export type ProxmoxAppService = ManagedAppService

export type ProxmoxApp = ManagedApp & {
  vmid: number
  guestName: string
  guestRunning: boolean
}

export type ProxmoxAppsResponse = {
  enabled: boolean
  lockedOff?: boolean
  reachable: boolean
  error?: string
  ts?: number
  apps: ProxmoxApp[]
}

export type HostAppsResponse = {
  hostId: string
  hostName: string
  kind?: string
  enabled: boolean
  lockedOff?: boolean
  reachable: boolean
  hasDocker?: boolean
  error?: string
  ts?: number
  apps: ManagedApp[]
}

export type AppUpdateEvent =
  | { typ: "start"; vmid?: number; hostId?: string; appId: string }
  | { typ: "info" | "log"; line: string }
  | { typ: "ping" }

export type AppUpdateResult<TApp extends ManagedApp = ManagedApp> = {
  ok: boolean
  reason?: string
  app?: TApp
  previousVersion?: string
}

export type ProxmoxAppUpdateEvent = AppUpdateEvent
export type ProxmoxAppUpdateResult = AppUpdateResult<ProxmoxApp>

export type Tile = {
  id?: string
  tileId?: TileId
  host: string
  name?: string
  kind?: EndpointKind
  transport?: "local" | "ssh"
  targetHost?: string
  allowActions?: boolean
  rootDir?: string
  reachable: boolean
  error?: string
  ts?: number
  mem?: Mem
  cpu?: Cpu
  meta?: RemoteMeta | null
  groups?: Record<string, Group> | null
  unassignedMb?: number | null
  unassignedPct?: number | null
  findingCount?: number
  worstFinding?: "crit" | "warn" | "info" | null
  containers?: number
  containersRunning?: number
  volumes?: { device: string; mount: string; usedMb: number; totalMb: number; pct: number }[] | null
  tmux?: number | null
  failedUnits?: string[] | null
}

export type Proc = {
  kind: "proc"
  pid: number
  ppid?: number
  name: string
  group: string
  label: string
  project?: string
  cmd: string
  rssMb: number
  swapMb: number
  ageH?: number
  protected: boolean
}

export type Container = {
  kind: "docker"
  id: string
  name: string
  rssMb?: number
  swapMb?: number
  state?: string
  status?: string
  running?: boolean
  memMeasured?: boolean
  protected: boolean
}

export type Finding = {
  kind: string
  severity: "crit" | "warn" | "info"
  title: string
  detail: string
  action?: { host: string; kind: "proc" | "docker"; ref: string | number; label?: string }
  fix?: { kind: string; label: string }
  browse?: string
}

export type Tmux = { name: string; owner: string; attached: boolean; panes: number; rssMb: number; swapMb: number; count: number }

export type Target = {
  host: string
  kind: "proc" | "docker" | "docker-start" | "tmux"
  ref: string | number
  name?: string
  owner?: string
  sock?: string
  label?: string
  mb?: number
}

export type ActResult = Target & { ok: boolean; reason: string }

// Ein Eintrag im Aktionsprotokoll. Beendete Prozesse verschwanden vorher
// spurlos — die Frage "was war das eigentlich?" kommt aber erst Tage
// spaeter, wenn etwas fehlt.
export type JournalEntry = {
  zeit: string
  wer: string
  was: string
  host: string
  art: string
  ref: number | null
  ok: boolean
  grund: string
  hinweis?: string
}

class SessionExpired extends Error {}
// Wake-on-LAN. `measured` ist bewusst getrennt von `reachable`: eine
// abgerissene SSH-Verbindung zur DiskStation heisst NICHT, dass der
// Rechner aus ist — sie heisst, dass niemand nachsehen konnte. Ohne die
// Unterscheidung stuende "schlaeft" fuer einen laufenden PC.
export type WolTarget = {
  id: string
  name: string
  mac: string
  measured: boolean
  reachable: boolean
  ip?: string | null
  openPorts?: number[]
  reason?: string
}

export type WolResult = {
  ok: boolean
  id: string
  name: string
  reason: string
  sent?: number
  already?: boolean
}

// Fortschritt eines laufenden Stopplaufs. `start-ziel` kommt VOR der
// Aktion (damit sichtbar ist, woran gerade gearbeitet wird), `ziel`
// danach mit dem Ergebnis.
export type ActFortschritt =
  | { typ: "start"; gesamt: number }
  | { typ: "start-ziel"; index: number; label: string }
  | { typ: "ziel"; index: number; gesamt: number; label: string; ok: boolean; reason: string }
  | { typ: "nachmessen" }

export type ActAntwort = {
  results: ActResult[]
  ok: number
  failed: number
  before: Mem | null
  after: Mem | null
  freedSwapMb: number | null
  freedRamMb: number | null
}

export { SessionExpired }

// Liest eine NDJSON-Antwort Zeile für Zeile. Bewusst kein EventSource:
// das kann nur GET, und Parameter gehören sauber in den POST-Body.
async function readNdjsonStream<TEvent extends { typ: string }, TFertig extends Record<string, unknown>>(
  path: string,
  payload: unknown,
  onEvent: (ev: TEvent) => void
): Promise<TFertig> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })
  if (!res.ok) throw await parseErrorResponse(res, path)
  if (!res.body) throw new Error(translateApi("auth.noResponse"))

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let rest = ""
  let fertig: TFertig | null = null

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    // Ein Chunk endet NICHT zuverlässig an einer Zeilengrenze — der
    // angebrochene Rest muss stehenbleiben, sonst zerfällt genau die
    // Zeile, die gerade wichtig ist.
    rest += decoder.decode(value, { stream: true })
    const zeilen = rest.split("\n")
    rest = zeilen.pop() ?? ""
    for (const z of zeilen) {
      if (!z.trim()) continue
      let o: TEvent | ({ typ: "fertig" } & TFertig)
      try { o = JSON.parse(z) } catch { continue }
      if (o.typ === "fertig") {
        const { typ: _typ, ...rein } = o
        fertig = rein as unknown as TFertig
      } else onEvent(o as TEvent)
    }
  }

  // Ohne Schlusszeile ist der Lauf abgebrochen — das darf NICHT als
  // Erfolg durchgehen, sonst meldet die Oberfläche "fertig" für einen
  // Vorgang, der mittendrin abgerissen ist.
  if (!fertig) throw new Error(translateApi("auth.streamAborted"))
  return fertig
}

async function reqStream(
  targets: Target[],
  onFortschritt: (f: ActFortschritt) => void
): Promise<ActAntwort> {
  return readNdjsonStream<ActFortschritt, ActAntwort>("/api/act", { targets, stream: true }, onFortschritt)
}

const CREDENTIAL_AUTH_PATHS = new Set(["/api/login", "/api/account"])

// Trennt abgelaufene Sitzungen sauber von falschen Zugangsdaten beim Login
// oder bei Passwortänderungen, damit 401 auf /api/login nicht "Sitzung abgelaufen" zeigt.
export async function parseErrorResponse(res: Response, path: string): Promise<Error> {
  const basePath = path.split("?")[0]
  if (res.status === 401 && !CREDENTIAL_AUTH_PATHS.has(basePath)) {
    return new SessionExpired(translateApi("auth.sessionExpired"))
  }
  const body = await res.json().catch(() => ({} as Record<string, unknown>))
  const msg = typeof body.error === "string" && body.error.trim()
    ? body.error.trim()
    : typeof body.message === "string" && body.message.trim()
      ? body.message.trim()
      : res.status === 429
        ? translateApi("auth.rateLimited")
        : translateApi("auth.httpError", { status: res.status })
  return new Error(msg)
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  })
  if (!res.ok) throw await parseErrorResponse(res, path)
  return res.json()
}

export const api = {
  setupState: () => req<{ configured: boolean; resetCommand?: string }>("/api/setup-state"),
  setup: (user: string, pass: string) =>
    req<{ ok: true }>("/api/setup", { method: "POST", body: JSON.stringify({ user, pass }) }),
  login: (user: string, pass: string) =>
    req<{ ok: true; user: string }>("/api/login", { method: "POST", body: JSON.stringify({ user, pass }) }),
  logout: () => req<{ ok: true }>("/api/logout", { method: "POST" }),
  // Benutzername und/oder Passwort. Leere Felder bleiben unveraendert,
  // das alte Passwort ist immer noetig.
  account: (oldPass: string, newPass: string, newUser: string) =>
    req<{ ok: true; user: string }>("/api/account", {
      method: "POST",
      body: JSON.stringify({ oldPass, newPass, newUser }),
    }),
  me: () => req<{ user: string | null; authRequired?: boolean }>("/api/me"),
  journal: () => req<{ entries: JournalEntry[] }>("/api/journal"),
  overview: (force = false) =>
    req<{ hosts?: Tile[]; vps: Tile | null; ds: Tile | null; proxmox?: ProxmoxTileData | null }>(
      `/api/overview${force ? "?force=1" : ""}`
    ),
  host: (id: string, force = false) =>
    req<{
      host: string
      name?: string
      kind?: EndpointKind
      reachable?: boolean
      error?: string
      allowActions?: boolean
      rootDir?: string
      meta?: RemoteMeta | null
      mem: Mem
      cpu: Cpu
      groups?: Record<string, Group>
      unassignedMb?: number
      unassignedPct?: number
      docker: Container[]
      volumes: Volume[]
      processes: Proc[]
      tmux?: Tmux[]
      findings?: Finding[]
      failedUnits?: string[]
    }>(`/api/hosts/${encodeURIComponent(id)}${force ? "?force=1" : ""}`),
  endpoints: () => req<{ endpoints: EndpointConfig[] }>("/api/endpoints"),
  tailscalePeers: () => req<{ available: boolean; peers: TailscalePeer[] }>("/api/endpoints/tailscale-peers"),
  testEndpoint: (body: { kind?: EndpointKind | "auto"; host: string; user: string; port?: number }) =>
    req<{
      ok: boolean
      detectedKind?: EndpointKind
      detectedName?: string
      detectedRootDir?: string
      tookMs?: number | null
      error?: string
      summary?: {
        hostname: string
        model: string
        os: string
        tempC: number | null
        cores: number | null
        ramTotalMb: number | null
        dockerCount: number
        volumesCount: number
      }
    }>("/api/endpoints/test", { method: "POST", body: JSON.stringify(body) }),
  createEndpoint: (body: {
    name: string
    kind: "linux" | "raspberry" | "macos" | "windows"
    host: string
    user?: string
    port?: number
    rootDir?: string
    enabled?: boolean
    allowActions?: boolean
  }) => req<{ ok: boolean; endpoint: EndpointConfig }>("/api/endpoints", { method: "POST", body: JSON.stringify(body) }),
  updateEndpoint: (
    id: string,
    patch: Partial<Pick<EndpointConfig, "name" | "kind" | "host" | "user" | "port" | "rootDir" | "enabled" | "allowActions">>
  ) =>
    req<{ ok: boolean; endpoint: EndpointConfig }>(`/api/endpoints/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteEndpoint: (id: string) =>
    req<{ ok: boolean; id: string }>(`/api/endpoints/${encodeURIComponent(id)}`, { method: "DELETE" }),
  layout: () => req<DashboardLayout>("/api/layout"),
  saveLayout: (layout: DashboardLayout) =>
    req<DashboardLayout>("/api/layout", { method: "PUT", body: JSON.stringify(layout) }),
  saveCardState: (id: string, open: boolean) =>
    req<DashboardLayout>("/api/layout/card", { method: "PATCH", body: JSON.stringify({ id, open }) }),
  vps: () =>
    req<{
      mem: Mem
      cpu: Cpu
      groups: Record<string, Group>
      unassignedMb: number
      unassignedPct: number
      docker: Container[]
      volumes: Volume[]
      processes: Proc[]
      tmux: Tmux[]
      findings: Finding[]
    }>("/api/vps"),
  ds: () =>
    req<{
      reachable: boolean
      error?: string
      mem: Mem
      cpu: Cpu
      processes: Proc[]
      docker: Container[]
      volumes: { device: string; mount: string; usedMb: number; totalMb: number; pct: number }[]
    }>("/api/ds"),
  // Mit Fortschrittsmeldung. Der Server schickt eine JSON-Zeile je
  // erledigtem Ziel und zum Schluss dieselbe Antwort wie `act()`.
  actStream: (targets: Target[], onFortschritt: (f: ActFortschritt) => void) =>
    reqStream(targets, onFortschritt),
  act: (targets: Target[]) =>
    req<{
      results: ActResult[]
      ok: number
      failed: number
      before: Mem | null
      after: Mem | null
      freedSwapMb: number | null
      freedRamMb: number | null
    }>("/api/act", { method: "POST", body: JSON.stringify({ targets }) }),
  maintain: (kind: string) =>
    req<{ ok: boolean; reason: string; freedMb?: number }>("/api/maintain", {
      method: "POST",
      body: JSON.stringify({ kind }),
    }),
  // Wake-on-LAN. `wol()` fragt nur nach, `wake()` sendet — getrennt, weil
  // nur das Senden protokolliert wird und ans Aktionslimit gebunden ist.
  wol: () => req<{ targets: WolTarget[] }>("/api/wol"),
  wake: (id: string) =>
    req<WolResult>("/api/wol", { method: "POST", body: JSON.stringify({ id }) }),
  disk: (dir: string, host: string) =>
    req<{
      ok: boolean
      reason?: string
      dir: string
      dirs: { path: string; name: string; mb: number | null; timedOut: boolean }[]
      files: { name: string; mb: number }[]
    }>("/api/disk", { method: "POST", body: JSON.stringify({ dir, host }) }),
  addons: () => req<AddonState>("/api/addons"),
  aiStatus: (force = false) => req<AiStatusResponse>(`/api/ai/status${force ? "?force=1" : ""}`),
  codexReset: (force = false) => req<CodexResetStatus>(`/api/ai/codex-reset${force ? "?force=1" : ""}`),
  claudeReset: (force = false) => req<ClaudeResetStatus>(`/api/ai/claude-reset${force ? "?force=1" : ""}`),
  aiConfig: (patch: Partial<AiConfig>) =>
    req<{ ok: boolean; config: AiConfig }>("/api/ai/config", { method: "POST", body: JSON.stringify(patch) }),
  aiCreateProfile: (body: {
    tool: AiTool
    name: string
    note?: string
    default_model?: string
    default_effort?: string
    allowed_models?: string[]
  }) => req<{ ok: boolean; tool: AiTool; name: string; path: string }>("/api/ai/profiles", { method: "POST", body: JSON.stringify(body) }),
  aiUpdateProfile: (
    tool: AiTool,
    name: string,
    patch: { enabled?: boolean; note?: string; default_model?: string; default_effort?: string; allowed_models?: string[] }
  ) =>
    req<{ ok: boolean }>(`/api/ai/profiles/${encodeURIComponent(tool)}/${encodeURIComponent(name)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  aiCodexDeviceStart: (name: string) =>
    req<{ ok: boolean; job_id: string; name: string; user_code: string; verification_url: string }>(
      "/api/ai/auth/codex-device/start",
      { method: "POST", body: JSON.stringify({ name }) }
    ),
  aiCodexDevicePoll: (jobId: string) =>
    req<{ ok: boolean; status: "pending" | "completed" | "error"; name?: string; email?: string; plan?: string; error?: string }>(
      "/api/ai/auth/codex-device/poll",
      { method: "POST", body: JSON.stringify({ jobId }) }
    ),
  aiAuthImport: (tool: AiTool, name: string, secret: string) =>
    req<{ ok: boolean; tool: AiTool; name: string }>("/api/ai/auth/import", {
      method: "POST",
      body: JSON.stringify({ tool, name, secret }),
    }),
  aiClaudeOAuthStart: (name: string) =>
    req<{ ok: boolean; job_id: string; name: string; auth_url: string }>("/api/ai/auth/claude-oauth/start", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  aiClaudeOAuthSubmit: (jobId: string, code: string) =>
    req<{ ok: boolean; status: string; name: string }>("/api/ai/auth/claude-oauth/submit", {
      method: "POST",
      body: JSON.stringify({ jobId, code }),
    }),
  aiStartHerdrSession: (body: {
    tool: AiTool
    name: string
    cwd?: string
    model?: string
    effort?: string
    workspaceId?: string
  }) =>
    req<{ ok: boolean; tool: AiTool; name: string; workspace_id: string; tab_id: string; pane_id: string; cwd: string; command: string }>(
      "/api/ai/session-start",
      { method: "POST", body: JSON.stringify(body) }
    ),
  proxmox: (force = false) => req<ProxmoxStatusResponse>(`/api/proxmox${force ? "?force=1" : ""}`),
  proxmoxConfig: (patch: Partial<ProxmoxAddonState>) =>
    req<{ ok: boolean; config: ProxmoxAddonState }>("/api/proxmox/config", {
      method: "POST",
      body: JSON.stringify(patch),
    }),
  proxmoxGuest: (body: {
    node: string
    type: "lxc" | "qemu"
    vmid: number
    action: "start" | "shutdown" | "reboot"
    name?: string
  }) =>
    req<{ ok: boolean; type: string; vmid: number; action: string; output?: string }>("/api/proxmox/guest", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  proxmoxApps: (force = false) => req<ProxmoxAppsResponse>(`/api/proxmox/apps${force ? "?force=1" : ""}`),
  proxmoxAppUpdateStream: (
    vmid: number,
    appId: string,
    onEvent: (ev: ProxmoxAppUpdateEvent) => void
  ) =>
    readNdjsonStream<ProxmoxAppUpdateEvent, ProxmoxAppUpdateResult>(
      "/api/proxmox/apps/update",
      { vmid, appId, stream: true },
      onEvent
    ),
  hostApps: (host: string, force = false) =>
    req<HostAppsResponse>(`/api/hosts/${encodeURIComponent(host)}/apps${force ? "?force=1" : ""}`),
  hostAppUpdateStream: (
    host: string,
    appId: string,
    onEvent: (ev: AppUpdateEvent) => void
  ) =>
    readNdjsonStream<AppUpdateEvent, AppUpdateResult>(
      `/api/hosts/${encodeURIComponent(host)}/apps/update`,
      { appId, stream: true },
      onEvent
    ),
  snippets: () => req<{ snippets: Snippet[] }>("/api/snippets"),
  createSnippet: (body: { title: string; code: string }) =>
    req<{ ok: boolean; snippet: Snippet }>("/api/snippets", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateSnippet: (id: string, patch: { title?: string; code?: string }) =>
    req<{ ok: boolean; snippet: Snippet }>(`/api/snippets/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteSnippet: (id: string) =>
    req<{ ok: boolean; id: string }>(`/api/snippets/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
}

// Grössen mit deutschem Dezimalkomma und passender Einheit. Ohne die
// TB-Stufe stand auf der Kachel "6291.2 GB" — technisch richtig, aber
// niemand liest daraus auf einen Blick "6,1 TB". Und der englische Punkt
// gehört in einer deutschen Oberfläche nicht in eine Zahl.
export function fmtMb(mb: number | null | undefined, intlLocale: string = getActiveIntlLocale()): string {
  if (mb == null) return "—"
  const a = Math.abs(mb)
  const fmt = (n: number, d: number) => n.toLocaleString(intlLocale, { minimumFractionDigits: d, maximumFractionDigits: d })
  if (a >= 1024 * 1024) return `${fmt(mb / 1048576, 1)} TB`
  if (a >= 1024) return `${fmt(mb / 1024, 1)} GB`
  return `${fmt(Math.round(mb), 0)} MB`
}

// Ampel. Die Schwellen sind bewusst pro Groesse verschieden: 80 % Platte
// ist entspannt, 80 % Swap ist ein Problem.
export function tone(pct: number, warn: number, crit: number) {
  if (pct >= crit) return "text-error"
  if (pct >= warn) return "text-warning"
  return "text-success"
}

export function barTone(pct: number, warn: number, crit: number) {
  if (pct >= crit) return "bg-error"
  if (pct >= warn) return "bg-warning"
  return "bg-brand"
}
