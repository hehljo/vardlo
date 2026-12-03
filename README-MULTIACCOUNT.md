# Multi-Account-Einrichtung für Windows, macOS & Linux (KI-Arbeitsanweisung)

Kopiere diese komplette Anweisung in eine lokale KI-Coding-Session auf deinem Ziel-PC (Windows, macOS oder Linux). Die KI richtet dir damit isolierte Profile (`codex-p`, `claude-p`, `agy-p`) ein und übernimmt bei Bedarf nur die nötigen Zugangsdaten vom VPS — ohne defekte `/root`-Symlinks oder große SQLite-Logs mitzunehmen.

---

## Auftrag an die lokale KI auf dem Ziel-PC

Richte auf diesem Rechner eine saubere, isolierte Multi-Account-CLI-Umgebung für **Codex CLI (`codex-p`)**, **Claude Code (`claude-p`)** und **Antigravity (`agy-p`)** ein.

### 1. Systemanalyse & Rückfragen vor Änderungen
1. Erkenne zuerst das Betriebssystem (`Windows`, `macOS`, `Linux`), die aktive Shell (`PowerShell` / `zsh` / `bash`), `$HOME` bzw. `%USERPROFILE%` und welche CLI-Binaries (`codex`, `claude`, `agy`, `python3`, `ssh`/`scp`) bereits installiert sind.
2. Frage mich kurz nach:
   - Welche Account-Namen eingerichtet werden sollen (z. B. `acc1`, `acc2`, `work`),
   - Ob die vorhandenen Token-/Config-Dateien per `scp` von meinem VPS geholt werden sollen (falls ja: SSH-Host/Tailscale-IP des VPS abfragen) **oder** ob auf diesem PC neu eingeloggt werden soll.

### 2. Architektur & Isolationsregeln (strikt einhalten)

- **Niemals** komplette Profilordner 1:1 per `scp -r` vom VPS kopieren — dort liegen harte `/root/...`-Symlinks und zig Megabyte SQLite-Logs (`logs_2.sqlite`, `state_5.sqlite`, `brain/`).
- Stattdessen auf diesem Rechner **frische Profilordner** anlegen und **pro Tool strikt isolieren**:

| Tool | Wrapper-Befehl | Isolierte Umgebungsvariable | Isolierte Auth-/Config-Dateien | Geteilte Elemente (Symlink / NTFS-Junction) |
|---|---|---|---|---|
| **Codex CLI** | `codex-p <name>` | `CODEX_HOME` → `<HOME>/.codex-profiles/<name>` | `auth.json`, `config.toml` (zwingend `cli_auth_credentials_store = "file"`) | `AGENTS.md`, `skills`, `skills-disabled`, `rules`, `hooks.json`, `plugins`, `models_cache.json` |
| **Claude Code** | `claude-p <name>` | `CLAUDE_CONFIG_DIR` → `<HOME>/.claude-profiles/<name>` | `.credentials.json`, `.claude.json` | `CLAUDE.md`, `settings.json`, `skills`, `agents`, `commands`, `hooks`, `plugins` |
| **Antigravity** | `agy-p <name>` | `AGY_PROFILE=<name>` + isoliertes `HOME`/`USERPROFILE` → `<HOME>/.agy-profiles/<name>` | `.gemini/antigravity-cli/antigravity-oauth-token`, `settings.json` | `.gemini/config` (inkl. `account_models.json`), `.gemini/skills`, `.ssh`, `.gitconfig`, `.claude` |

### 3. Betriebssystem-spezifische Umsetzung

#### A) Windows (PowerShell + `%USERPROFILE%`)
1. Lege unter `%USERPROFILE%\.local\bin` Wrapper-Skripte (`codex-p.cmd`, `claude-p.cmd`, `agy-p.cmd` oder PowerShell-Skripte + Eintrag im Benutzer-`PATH` sowie Funktionen im `$PROFILE`) an.
2. **Kein POSIX-`chmod` / keine Linux-Symlinks voraussetzen:**
   - Nutze für geteilte Verzeichnisse **NTFS-Junctions** (`New-Item -ItemType Junction -Path <ziel> -Target <quelle>`) — diese funktionieren unter Windows **ohne** Adminrechte.
   - Teile einzelne Konfigurationsdateien per Kopie oder Hardlink (`New-Item -ItemType HardLink`), falls kein Entwicklermodus aktiv ist.
3. **Codex unter Windows:**
   - Schreibe in jede Profil-`config.toml` zwingend `cli_auth_credentials_store = "file"`, damit Codex Auth-Tokens in `<CODEX_HOME>\auth.json` ablegt und nicht im Windows Credential Manager vermischt.
   - Entferne ggf. übernommene `[projects."/root/..."]`-Blöcke aus der VPS-`config.toml`, falls sie stören.
4. **Claude unter Windows:**
   - Setze `CLAUDE_CONFIG_DIR=%USERPROFILE%\.claude-profiles\<name>` vor dem Start von `claude`.
   - Schütze Token-Dateien per ACL ausschließlich für den eigenen Benutzer:
     `icacls "<pfad>" /inheritance:r /grant:r "$env:USERNAME:(R,W)"`

#### B) macOS & Linux (`zsh` / `bash`)
1. Verwende `~/.local/bin` (im `PATH`) und übernimm oder installiere die Python-Wrapper aus `ai-accounts/` (`codex_profile.py`, `claude_profile.py`, `profile_common.py`, `ai_usage.py`) bzw. `~/.local/bin/agy-profile`.
2. Setze `AI_ACCOUNTS_REAL_HOME="$HOME"`, falls nicht `/root` verwendet wird.
3. **Codex auf macOS/Linux:** Erzwinge `cli_auth_credentials_store = "file"` in jeder Profil-`config.toml` und entferne `DBUS_SESSION_BUS_ADDRESS` im Child-Environment auf Linux.
4. **Claude auf macOS:** Nutze pro Profil `CLAUDE_CONFIG_DIR="$HOME/.claude-profiles/<name>"` und lege `.credentials.json` + `.claude.json` mit Rechten `0600` ab (damit Profile nicht über den macOS-Schlüsselbund kollidieren).

### 4. Zugangsdaten sauber vom VPS übernehmen (optional)

Falls ich die Accounts vom VPS übernehmen möchte, kopiere **ausschließlich** diese Dateien (anschließend Rechte auf `0600` bzw. `icacls` setzen):
1. Zentrale Metadaten:
   - `root@<VPS>:/root/.config/ai-accounts/config.json` → `<HOME>/.config/ai-accounts/config.json`
   - `root@<VPS>:/root/.gemini/config/account_models.json` → `<HOME>/.gemini/config/account_models.json`
2. Je Profil `<name>` (bzw. `default`):
   - **Codex:** `/root/.codex-profiles/<name>/auth.json` + `config.toml` (oder `/root/.codex/...` für `default`)
   - **Claude:** `/root/.claude-profiles/<name>/.credentials.json` + `.claude.json` (oder `/root/.claude/.credentials.json` + `/root/.claude.json` für `default`)
   - **Antigravity:** `/root/.agy-profiles/<name>/.gemini/antigravity-cli/antigravity-oauth-token`

**Wichtiger Hinweis zur OAuth-Token-Rotation:** Wenn VPS und Ziel-PC denselben Refresh-Token unabhängig erneuern, kann ein Token auf dem anderen Gerät ablaufen. Logge das betroffene Profil auf diesem PC dann einfach einmalig neu ein (`codex-p <name> login`, `claude-p <name>` bzw. `agy-p <name>`).

### 5. Verifikation (Pflicht vor Abschluss)
Prüfe nach der Einrichtung zwingend jeden Punkt und melde erst danach Fertigstellung:
1. **Isolationstest:** Starte in jedem Profil den Status-Check (z. B. `codex-p <name> login status`, `claude-p <name> auth status`) und prüfe, dass der Konfigurationspfad auf `<HOME>/.*-profiles/<name>` zeigt und **nicht** auf `default` zurückfällt.
2. **Kein Secret-Leak:** Gib niemals Tokens, Refresh-Tokens oder JSON-Credentials im Chat oder in Logs aus.
3. **Nutzungs-Übersicht:** Nenne mir am Ende alle eingerichteten Befehle (`codex-p <name>`, `claude-p <name>`, `agy-p <name>`) samt dem geprüften Status je Profil.
