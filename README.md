# Vardlo

**English** · [Deutsch](README.de.md)

![Vardlo](src/assets/brand/horizontal-light.svg)

![Node.js](https://img.shields.io/badge/Node.js-24%2B-339933?logo=nodedotjs&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-v4-06B6D4?logo=tailwindcss&logoColor=white)
![Express](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)
![Python](https://img.shields.io/badge/Python-3.12%2B-3776AB?logo=python&logoColor=white)
![Tailscale](https://img.shields.io/badge/Network-Tailscale-242424?logo=tailscale&logoColor=white)
![PWA](https://img.shields.io/badge/Mobile-PWA_ready-0B7A6B)
![License](https://img.shields.io/badge/License-MIT-0B7A6B)

**Vardlo – Personal Infrastructure Hub. Your systems. Your control.**

Lightweight, low-overhead control and maintenance dashboard for VPS hosts, Synology DiskStation NAS, Proxmox VE, Linux, Raspberry Pi, macOS, and Windows endpoints, Wake-on-LAN, multi-account AI CLI profiles, and reusable code snippets — secured inside your Tailnet, mobile-friendly, and installable as an iOS PWA.

![Vardlo Overview](docs/VardloScreenshot.png)

---

## Why Vardlo Exists

Traditional monitoring stacks often fail homelab and VPS setups in two ways: they either burn resources through constant background polling and time-series databases, or they only show charts without letting you act directly.

**Vardlo relies strictly on on-demand live measurements without background polling** and solves practical day-to-day issues:
- **Accurate memory & swap accounting:** Attributes RAM and swap across processes, Docker containers, tmux sessions, MCP servers, and dev servers instead of hiding swap hogs.
- **Act instead of just watching:** Stop processes, start/stop Docker containers (never delete), vacuum `journald`, manage Proxmox guests, and wake LAN hosts via DiskStation.
- **Verify instead of guessing:** Every cleanup and wake action re-measures the real outcome and logs it in the action history.

---

## Features

| Area | Capabilities |
|---|---|
| **VPS & DiskStation** | Live RAM, swap, CPU load including real `ioWaitPct`, local block devices/volumes (`df -PB1 -l`), process & container controls, disk browser (`du` tree) |
| **Universal Endpoints** | Agentless Tailscale SSH modules for **Linux, Raspberry Pi** (including temperature, `vcgencmd get_throttled`, failed `systemd` units), **macOS**, and **Windows** |
| **Host Apps *(Docker / Compose)*** | Automatic per-host **Apps** section on VPS, DiskStation, Linux, Raspberry Pi, and macOS whenever Docker apps exist — resolves current vs. available versions via OCI registries, clickable web UI URLs (LAN & Tailscale Serve, labeled per service on multi-app Compose stacks), running/stopped filters, Portainer bind-mount Compose paths (`stack.env` + `-p <project>`), and live-streamed Compose updates |
| **Findings Engine** | Strict, low-noise thresholds for long-running processes, `journald` size, cache directories, stale dev servers, duplicate MCP servers, swap balance, and full volumes |
| **Proxmox VE *(optional module)*** | Batched on-demand SSH fetch (`pvesh get /cluster/resources`) — node status, storage usage, LXC/QEMU overview with confirmed start, reboot, and shutdown, plus dynamic LXC app discovery (**Docker Compose** & **Proxmox Helper Scripts**) with installed vs. available version comparison (OCI registry & GitHub releases), clickable app URLs (LAN & Tailscale Serve), and confirmed live-streamed updates |
| **AI Accounts Hub *(optional module)*** | Unified overview & profile management for **Antigravity (`agy-p`)**, **Claude Code (`claude-p`)**, and **Codex CLI (`codex-p`)** including 5h/7d quotas, device-auth/OAuth, active sessions, direct Herdr tab launch, hiding disabled accounts, and cached global reset forecasts & timelines (`codex-reset.com` / `claude-resets.com`) |
| **Wake-on-LAN** | Sends magic packets via DiskStation into the local LAN followed by TCP port checks (`3389`, `445`, `135`) with live wait feedback |
| **Flexible Dashboard** | Drag-and-drop or touch-arrow (`↑` / `↓`) tile reordering, `Half` / `Full` width toggle, and visibility controls synced across devices |
| **Collapsible Detail Cards** | All detail cards (`Running Sessions`, `Findings`, `Node`, `Storage`, `History`, accounts, VMs) persist their open/collapsed state |
| **Snippet Manager** | Manage commands and prompts with title and code from the header — search, 1-click copy, rename, edit & delete (including auto-seed from [`README-MULTIACCOUNT.md`](README-MULTIACCOUNT.md)) |
| **Help & Setup Guide** | Structured help dialog (`?` in header) covering multi-account setup, auth/password reset, endpoints/Proxmox, and layout/PWA with a direct jump to the setup prompt in Snippets |
| **Multilingual UI (DE/EN)** | Automatic browser/system language detection with instant **System / Deutsch / English** switcher (`DE`/`EN` in header, Modules dialog, and Login/Recovery views) |

---

## Architecture

| Path | Purpose |
|---|---|
| [`server/index.mjs`](server/index.mjs) | Express 5 server, Tailscale proxy & session auth, in-memory cache (`cached`/`refresh`), action log (`.data/aktionen.json`), and API routes |
| [`server/collect.mjs`](server/collect.mjs) | VPS metrics (`/proc`, cgroup v2, Docker, tmux, `readVolumes`, live `readCpu` with `ioWaitPct`) |
| [`server/collect-ds.mjs`](server/collect-ds.mjs) | Single-shot SSH collector for Synology DiskStation (cgroup v1, processes, Docker, volumes) |
| [`server/endpoints.mjs`](server/endpoints.mjs) | Universal endpoint registry (`.data/endpoints.json`) & Tailscale peer discovery |
| [`server/collect-remote.mjs`](server/collect-remote.mjs) | Agentless SSH collectors for Linux, Raspberry Pi, macOS, and Windows |
| [`server/docker-apps.mjs`](server/docker-apps.mjs), [`server/host-apps.mjs`](server/host-apps.mjs) | Shared OCI registry/URL/Compose discovery and per-host app detection & streamed updates for VPS, DiskStation, Linux, Raspberry Pi, and macOS |
| [`server/findings.mjs`](server/findings.mjs) | Findings engine with strict thresholds and `journald` vacuuming |
| [`server/proxmox.mjs`](server/proxmox.mjs), [`server/proxmox-apps.mjs`](server/proxmox-apps.mjs) | Optional Proxmox module (`pvesh` over SSH, `pct`/`qm` control, `.data/proxmox.json`) plus dynamic LXC app & version discovery and streamed updates (`pct exec`) |
| [`server/wol.mjs`](server/wol.mjs) | Wake-on-LAN via DiskStation (Python UDP broadcast + TCP port probe) |
| [`server/layout.mjs`](server/layout.mjs) | Persistent tile layout & detail card states (`.data/layout.json`) |
| [`server/snippets.mjs`](server/snippets.mjs) | Persistent snippet manager (`.data/snippets.json`) |
| [`server/ai-accounts.mjs`](server/ai-accounts.mjs) | Bridge to Python profile/usage engine and parallel reset-tracker fetch |
| [`server/codex-reset.mjs`](server/codex-reset.mjs), [`server/claude-reset.mjs`](server/claude-reset.mjs), [`server/external-reset-cache.mjs`](server/external-reset-cache.mjs) | Server-side cached reset trackers (`codex-reset.com` / `claude-resets.com`) with URL validation |
| [`server/auth-config.mjs`](server/auth-config.mjs), [`server/reset-password.mjs`](server/reset-password.mjs) | Atomic `0600` auth config helper & SSH password reset CLI (`npm run reset-password`) |
| [`ai-accounts/`](ai-accounts/) | Isolated CLI wrappers (`codex-p`, `claude-p`), `ai-usage`, OAuth/device-auth helpers, and sabotage gate tests |
| [`src/`](src/) | React 19, TypeScript, Vite, and Tailwind v4 frontend (`dist/`, Midnight Teal theme & WARD logo) |
| [`project_meta.json`](project_meta.json) | Central brand, theme, and PWA metadata (Single Source of Truth) |

---

## Quick Start & Setup

### 1. Dependencies & Configuration

```bash
npm install
cp .env.example .env
```

Configure your local hosts in `.env` (gitignored):

```dotenv
DS_HOST=100.x.x.x
DS_USER=your-nas-user
PORT=8899

# Optional: Proxmox module
PROXMOX_HOST=100.x.x.x
PROXMOX_USER=root

# Optional: Wake-on-LAN targets (id|Name|MAC|IP|Ports)
# WOL_TARGETS=gaming-pc|Gaming-PC|00:11:22:33:44:55|192.168.1.100|3389/445/135
```

Optional hardening flags in `.env`:
- `ENABLE_AI_ACCOUNTS=false` — hard-disables the AI Accounts add-on
- `ENABLE_PROXMOX=false` — hard-disables the Proxmox module
- `PROXMOX_ALLOW_ACTIONS=false` — puts Proxmox into read-only mode (disables start/stop/reboot)

### 2. Build Frontend & Start Service

```bash
npm run build
bash install-service.sh          # installs serverwacht.service (systemd, Restart=always; backward-compatible unit name)
systemctl status serverwacht
```

For HTTPS (required for iOS PWA install and Clipboard API over Tailscale):

```bash
tailscale serve --bg --https=10003 http://127.0.0.1:8899
```

On iPhone, open your HTTPS Tailscale URL in Safari → **Share** → **Add to Home Screen**.

---

## CLI Profiles & Multi-Account Usage

[`ai-accounts/`](ai-accounts/) provides isolated CLI wrappers and a shared usage engine:

- `codex-p <name>` → isolated `CODEX_HOME` enforcing `cli_auth_credentials_store = "file"` (avoids D-Bus keyring leaks)
- `claude-p <name>` → isolated `CLAUDE_CONFIG_DIR`
- `ai-usage [status --json]` → dynamic discovery of all profiles (including `agy-p`), live quotas, next-start recommendations, and `/proc` session matching (including Herdr)

A ready-to-paste AI setup prompt for provisioning a new **Windows, macOS, or Linux** machine lives in [`README-MULTIACCOUNT.md`](README-MULTIACCOUNT.md) (also accessible directly via **Snippets** or the `?` help dialog in the dashboard).

---

## Security Model

- **Strict network binding:** The Express server binds exclusively to `127.0.0.1` and the Tailscale IPv4 address — never `0.0.0.0`.
- **Server-side execution guards:** Protected system services and containers are rejected on the server, not merely disabled in the UI; the dashboard protects its own process tree.
- **No secret leaks:** Credentials, tokens, and password hashes stay on the host with `0600` permissions (`.env`, `.data/`, `~/.config/ai-accounts/`) and are never returned to browser responses or the action log.
- **Validated SSH parameters:** Hostnames, usernames, VMIDs (`^\d{1,7}$`), endpoint IDs, actions, app IDs, Compose file/env paths, Compose project names, and card/snippet IDs are strictly validated against allowlists/regexes server-side; app updates respect read-only endpoint/Proxmox flags and always re-probe live container state instead of trusting client paths.
- **Auth, password reset & rate limiting:** Tailscale proxy headers are only trusted over loopback (`127.0.0.1` / `::1`); login and action routes are rate-limited. Forgotten passwords can be reset over SSH via `npm run reset-password` (`node server/reset-password.mjs`), writing atomically (`0600`) while preserving `sessionSecret`.

---

## Quality Assurance & Gates

```bash
npm run lint                                        # Oxlint
npm run build                                       # TypeScript + Vite production build
python3 ai-accounts/tests/test_ai_profiles_gate.py  # Healthy runs + isolated sabotage tests
node ai-accounts/tests/e2e_ui_check.mjs             # Playwright E2E against running service
/usr/local/bin/ruttla /root/vps-dashboard           # Static architecture & security check
```

---

## Measured System Quirks (From Production)

These implementation details are documented in the code and verified by live measurements:
- **`docker ps` vs. cgroup v2:** `docker ps` outputs 12-character short IDs while cgroup paths contain 64-character IDs — matching uses prefix comparison and subtracts container/bot PIDs from `/proc` totals to avoid double counting.
- **Process parent chains:** `PPID` is parsed from `/proc/<pid>/status` instead of `/proc/<pid>/stat` because process names in parentheses may contain spaces.
- **Synology DiskStation (DSM) & Portainer:** cgroup v1 (no container swap counters), `/usr/local/bin/docker`, no `sudo` in batch SSH, link-local/bridge interfaces (`169.254.*`, `hassio`, `docker*`) filtered from app URLs, Portainer `/data/compose/...` paths remapped via bind mounts to readable host paths (preserving `stack.env` and `-p <project>`), and single-shot SSH batching cuts latency under I/O load from ~25 s down to ~1–5 s.
- **Caching:** `inflight` deduplication prevents parallel SSH storms for the same metric; expired cache entries (`stale`) are served immediately and refreshed in the background.

---

## License

Licensed under the [MIT License](LICENSE) (`Copyright (c) 2026 lupfa`). Provided "as is" without warranty — any process, container, service, or host actions executed via SSH are performed at your own risk.
