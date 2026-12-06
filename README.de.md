# Vardlo

[English](README.md) · **Deutsch**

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

**Vardlo – Deine IT-Zentrale. Deine Systeme. Deine Kontrolle.**

Schlankes, ressourcenarmes Kontroll- und Wartungs-Dashboard für VPS, Synology DiskStation, Proxmox VE, Linux-, Raspberry-Pi-, macOS- und Windows-Endpunkte, Wake-on-LAN, Multi-Account-KI-Profile und eigene Code-Snippets — abgesichert im Tailnet, mobil bedienbar und als iOS-PWA installierbar.

![Vardlo Übersicht](docs/VardloScreenshot.png)

---

## Warum es Vardlo gibt

Herkömmliche Monitoring-Tools scheitern im Homelab-Alltag oft an zwei Dingen: Entweder fressen sie selbst dauerhaft Ressourcen durch Dauer-Polling und Zeitreihendatenbanken, oder sie zeigen nur Diagramme ohne direkte Eingriffsmöglichkeit.

**Vardlo setzt bewusst auf reine Live-Werte ohne Dauer-Polling** und löst konkrete Praxisprobleme:
- **Reale Swap- & Speicher-Bilanz:** Ordnet Prozesse, Docker-Container, tmux-Sessions, MCP-Server und Dev-Server sauber zu, statt versteckte Speicherfresser im Swap zu übersehen.
- **Eingreifen statt nur zuschauen:** Prozesse beenden, Docker-Container stoppen/starten (nie löschen), `journald` kürzen, Proxmox-Gäste steuern und LAN-Rechner via DiskStation aufwecken.
- **Nachmessen statt raten:** Jede Bereinigungs- und Weckaktion misst das echte Ergebnis nach und protokolliert es im Aktionsverlauf.

---

## Funktionsumfang

| Bereich | Funktionen |
|---|---|
| **VPS & DiskStation** | Live-RAM, Swap, CPU-Last inkl. echtem `ioWaitPct`, lokale Blockgeräte/Volumes (`df -PB1 -l`), Prozess- & Container-Verwaltung, Dateibrowser (`du`-Baum) |
| **Universelle Endpunkte** | Agentenlose Tailscale-SSH-Module für **Linux, Raspberry Pi** (inkl. Temperatur, `vcgencmd get_throttled`, `systemd`-Status), **macOS** und **Windows** |
| **Host-Apps *(Docker / Compose)*** | Automatische **Apps**-Sektion pro Host auf VPS, DiskStation, Linux, Raspberry Pi und macOS, sobald Docker-Apps laufen — prüft aktuelle vs. verfügbare Version per OCI-Registry, zeigt klickbare Web-URLs (LAN & Tailscale Serve, bei Multi-App-Stacks je Dienst beschriftet), Laufend-/Gestoppt-Filter, Portainer-Bind-Mount-Auflösung (`stack.env` & `-p <projekt>`) und gestreamte Compose-Updates |
| **Befunde (Findings)** | Harte, fehlalarmarme Schwellenwerte für Dauerläufer, `journald`-Größe, Cache-Ordner, alte Dev-Server, MCP-Doppelungen, Swap-Bilanz & volle Volumes |
| **Proxmox VE *(optionales Modul)*** | Gebündelter SSH-Abruf (`pvesh get /cluster/resources`) auf Abruf — Node-Status, Storages, LXC/QEMU-Übersicht inkl. Start, Neustart & Herunterfahren mit Bestätigung sowie dynamische App-Erkennung in LXCs (**Docker Compose** & **Proxmox Helper Scripts**) mit Versionsvergleich (aktuell vs. verfügbar per OCI-Registry & GitHub-Releases), klickbaren App-URLs (LAN & Tailscale Serve) und Live-Update-Stream |
| **KI-Konten-Hub *(optionales Modul)*** | Einheitliche Übersicht & Profil-Verwaltung für **Antigravity (`agy-p`)**, **Claude Code (`claude-p`)** und **Codex CLI (`codex-p`)** inkl. 5h-/7d-Quotas, Device-Auth/OAuth, laufenden Sessions, direktem Herdr-Tab-Start, Ausblenden deaktivierter Konten sowie gecachten globalen Reset-Prognosen & Timelines (`codex-reset.com` / `claude-resets.com`) |
| **Wake-on-LAN** | Magic Packets über die DiskStation ins Heim-LAN senden + anschließender TCP-Port-Check (`3389`, `445`, `135`) mit Live-Warteanzeige |
| **Flexibles Dashboard** | Kachel-Reihenfolge, Breite (`Halb` / `Voll`) & Ausblenden per Drag & Drop oder Touch-Pfeilen (`↑` / `↓`), geräteübergreifend gespeichert |
| **Zuklappbare Detail-Cards** | Alle Detail-Karten (`Laufende Sessions`, `Befunde`, `Node`, `Speicher`, `Verlauf`, Konten, VMs) merken ihren Offen-/Zu-Status |
| **Snippet-Manager** | Eigene Befehle & Prompts mit Titel und Code im Header verwalten — suchen, 1-Klick-kopieren, umbenennen, bearbeiten & löschen (inkl. Auto-Seed für [`README-MULTIACCOUNT.md`](README-MULTIACCOUNT.md)) |
| **Hilfe & Setup-Guide** | Strukturierter Hilfe-Dialog (`?` im Header) zu Multi-Account, Anmeldung/Passwort-Reset, Endpunkten/Proxmox & Layout/PWA mit direktem Sprung zum Multi-Account-Prompt in den Snippets |
| **Zweisprachige Oberfläche (DE/EN)** | Automatische Browser-/Systemspracherkennung mit direktem Umschalter **System / Deutsch / English** (Header, Modul-Dialog sowie Login-/Wiederherstellungsansicht) |

---

## Architektur

| Pfad | Aufgabe |
|---|---|
| [`server/index.mjs`](server/index.mjs) | Express-5-Server, Tailscale-Proxy-/Session-Auth, Caching (`cached`/`refresh`), Aktionsjournal (`.data/aktionen.json`) & API |
| [`server/collect.mjs`](server/collect.mjs) | VPS-Metriken (`/proc`, cgroup v2, Docker, tmux, `readVolumes`, Live-`readCpu` mit `ioWaitPct`) |
| [`server/collect-ds.mjs`](server/collect-ds.mjs) | Gebündelter SSH-Abruf für Synology DiskStation (cgroup v1, Prozesse, Docker, Volumes) |
| [`server/endpoints.mjs`](server/endpoints.mjs) | Universelle Endpunkt-Registry (`.data/endpoints.json`) & Tailscale-Peer-Erkennung |
| [`server/collect-remote.mjs`](server/collect-remote.mjs) | Agentenlose SSH-Collectoren für Linux, Raspberry Pi, macOS und Windows |
| [`server/docker-apps.mjs`](server/docker-apps.mjs), [`server/host-apps.mjs`](server/host-apps.mjs) | Gemeinsame OCI-/URL-/Compose-Erkennung sowie Host-übergreifende App-Erkennung & Live-Updates für VPS, DiskStation, Linux, Raspberry Pi und macOS |
| [`server/findings.mjs`](server/findings.mjs) | Befund-Engine mit klaren Schwellenwerten und `journald`-Kürzung |
| [`server/proxmox.mjs`](server/proxmox.mjs), [`server/proxmox-apps.mjs`](server/proxmox-apps.mjs) | Optionales Proxmox-Modul (`pvesh` über SSH, `pct`/`qm`-Steuerung, `.data/proxmox.json`) sowie dynamische App- & Versionserkennung inkl. gestreamter Updates (`pct exec`) |
| [`server/wol.mjs`](server/wol.mjs) | Wake-on-LAN über DiskStation (Python-UDP-Broadcast + TCP-Port-Probe) |
| [`server/layout.mjs`](server/layout.mjs) | Persistente Kachel-Anordnung & Detail-Card-Zustände (`.data/layout.json`) |
| [`server/snippets.mjs`](server/snippets.mjs) | Persistenter Snippet-Manager (`.data/snippets.json`) |
| [`server/ai-accounts.mjs`](server/ai-accounts.mjs) | Brücke zur Python-Profil- & Usage-Engine sowie gebündelter Abruf der Reset-Tracker |
| [`server/codex-reset.mjs`](server/codex-reset.mjs), [`server/claude-reset.mjs`](server/claude-reset.mjs), [`server/external-reset-cache.mjs`](server/external-reset-cache.mjs) | Serverseitig gecachte Reset-Tracker (`codex-reset.com` / `claude-resets.com`) mit URL-Prüfung |
| [`server/auth-config.mjs`](server/auth-config.mjs), [`server/reset-password.mjs`](server/reset-password.mjs) | Atomare `0600`-Zugangsverwaltung & SSH-Passwort-Reset-CLI (`npm run reset-password`) |
| [`ai-accounts/`](ai-accounts/) | Isolierte Wrapper (`codex-p`, `claude-p`), `ai-usage`, OAuth-/Device-Auth-Helfer & Sabotage-Gate-Tests |
| [`src/`](src/) | React-19-, TypeScript-, Vite- & Tailwind-v4-Frontend (`dist/`, Midnight-Teal-Theme & WARD-Logo) |
| [`project_meta.json`](project_meta.json) | Zentrale Marken-, Theme- und PWA-Metadaten (Single Source of Truth) |

---

## Schnellstart & Einrichtung

### 1. Abhängigkeiten & Konfiguration

```bash
npm install
cp .env.example .env
```

In `.env` (bleibt lokal, siehe `.gitignore`) die gewünschten Hosts eintragen:

```dotenv
DS_HOST=100.x.x.x
DS_USER=dein-nas-user
PORT=8899

# Optional: Proxmox-Modul
PROXMOX_HOST=100.x.x.x
PROXMOX_USER=root

# Optional: Wake-on-LAN Ziele (id|Name|MAC|IP|Ports)
# WOL_TARGETS=gaming-pc|Gaming-PC|00:11:22:33:44:55|192.168.1.100|3389/445/135
```

Optionale Härtungs-Schalter für `.env`:
- `ENABLE_AI_ACCOUNTS=false` — schaltet das KI-Konten-Addon hart ab
- `ENABLE_PROXMOX=false` — schaltet das Proxmox-Modul hart ab
- `PROXMOX_ALLOW_ACTIONS=false` — erlaubt auf Proxmox nur Lesen (keine Start-/Stop-Aktionen)

### 2. Frontend bauen & Dienst starten

```bash
npm run build
bash install-service.sh          # richtet serverwacht.service (systemd, Restart=always; kompatibler Unit-Name) ein
systemctl status serverwacht
```

Für HTTPS (erforderlich für iOS-PWA und Clipboard-API über Tailscale):

```bash
tailscale serve --bg --https=10003 http://127.0.0.1:8899
```

Auf dem iPhone in Safari die HTTPS-Tailscale-URL öffnen → **Teilen** → **Zum Home-Bildschirm**.

---

## CLI-Profile & Multi-Account-Nutzung

Unter [`ai-accounts/`](ai-accounts/) liegen die isolierten CLI-Wrapper und die gemeinsame Usage-Engine:

- `codex-p <name>` → isoliertes `CODEX_HOME` mit erzwungenem `cli_auth_credentials_store = "file"` (ohne D-Bus-Keyring-Leak)
- `claude-p <name>` → isoliertes `CLAUDE_CONFIG_DIR`
- `ai-usage [status --json]` → dynamische Discovery aller Profile (inkl. `agy-p`), Live-Quotas, Empfehlung & `/proc`-Session-Zuordnung (auch über Herdr)

Für die Einrichtung auf einem neuen **Windows-, macOS- oder Linux-PC** liegt eine fertige KI-Arbeitsanweisung in [`README-MULTIACCOUNT.md`](README-MULTIACCOUNT.md) (im Dashboard auch direkt über die **Snippets** bzw. den Hilfe-Dialog `?` erreichbar).

---

## Sicherheitskonzept

- **Strikte Netzbindung:** Der Express-Server bindet ausschließlich an `127.0.0.1` und die Tailscale-IPv4-Adresse — niemals an `0.0.0.0`.
- **Schutz in der Ausführung:** Geschützte Systemdienste und Container werden serverseitig abgelehnt, nicht nur in der UI ausgegraut; das Dashboard schützt seine eigene Prozesskette.
- **Keine Secret-Leaks:** Credentials, Tokens und Hashes liegen ausschließlich mit Modus `0600` auf dem Host (`.env`, `.data/`, `~/.config/ai-accounts/`) und verlassen nie das Backend Richtung Browser-Response oder Aktionsprotokoll.
- **Sichere SSH-Parameter:** Hostnamen, Benutzer, VMIDs (`^\d{1,7}$`), Endpunkt-IDs, Aktionen, App-IDs, Compose-/Env-Pfade, Compose-Projektnamen und Karten-/Snippet-IDs werden serverseitig per Regex/Allowlist geprüft; App-Updates respektieren Schreibschutz-Flags je Host/Proxmox und ermitteln Zielpfade ausschließlich über erneuten Live-Abruf statt aus Client-Eingaben.
- **Auth, Passwort-Reset & Rate-Limiting:** Tailscale-Proxy-Header werden nur akzeptiert, wenn die Anfrage über Loopback (`127.0.0.1` / `::1`) eintrifft; Login und Aktionen sind rate-limitiert. Ein vergessenes Passwort lässt sich per SSH über `npm run reset-password` (bzw. `node server/reset-password.mjs`) atomar mit Modus `0600` neu setzen, ohne bestehende `sessionSecret`-Sitzungen zu verwerfen.

---

## Qualitätssicherung & Gates

```bash
npm run lint                                        # Oxlint
npm run build                                       # TypeScript + Vite Produktions-Build
python3 ai-accounts/tests/test_ai_profiles_gate.py  # Gesund-Läufe + isolierte Sabotage-Tests
node ai-accounts/tests/e2e_ui_check.mjs             # Playwright-E2E gegen laufenden Dienst
/usr/local/bin/ruttla /root/vps-dashboard           # Statische Architektur- & Sicherheitsprüfung
```

---

## Gemessene System-Eigenheiten (aus dem Betrieb)

Diese technischen Details sind direkt im Code kommentiert und durch Betriebsmessungen belegt:
- **`docker ps` vs. cgroup v2:** `docker ps` liefert 12-stellige Short-IDs, cgroup-Pfade 64-stellige — daher wird über Präfix-Abgleich gematcht und Container-/Bot-PIDs werden aus der `/proc`-Zählung herausgerechnet, um Doppelzählung zu vermeiden.
- **Prozess-Elternkette:** `PPID` wird über `/proc/<pid>/status` statt `/proc/<pid>/stat` gelesen (Prozessnamen in Klammern können Leerzeichen enthalten).
- **Synology DiskStation (DSM) & Portainer:** cgroup v1 (keine Container-Swap-Zahlen), `/usr/local/bin/docker`, kein `sudo` im Batch-SSH, Link-Local-/Bridge-Netze (`169.254.*`, `hassio`, `docker*`) bei App-URLs gefiltert, Portainer-Pfade (`/data/compose/...`) per Bind-Mount auf lesbare Host-Pfade inkl. `stack.env` und `-p <projekt>` abgebildet; gebündelter Einzelaufruf reduziert Laufzeit unter IO-Last von ~25 s auf ~1–5 s.
- **Caching:** `inflight`-Deduplizierung verhindert parallele SSH-Stürme auf derselben Messung; abgelaufene Cache-Werte (`stale`) werden sofort ausgeliefert und im Hintergrund erneuert.

---

## Lizenz

Dieses Projekt steht unter der [MIT-Lizenz](LICENSE) (`Copyright (c) 2026 lupfa`). Bereitgestellt „wie besehen“ ohne Gewährleistung — insbesondere bei Eingriffen in Prozesse, Container, Dienste oder Hosts per SSH erfolgt der Betrieb auf eigene Verantwortung.
