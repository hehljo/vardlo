#!/usr/bin/env python3
"""Profil-Wrapper für parallele/isolierte Claude-Code-Konten (`claude-p`)."""

from __future__ import annotations

import os
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from profile_common import (  # noqa: E402
    assert_isolation,
    ensure_private_dir,
    iter_profile_dirs,
    prepend_local_bin,
    sync_items,
    validate_profile_name,
)

SHARED_CLAUDE_ITEMS: tuple[str, ...] = (
    "CLAUDE.md",
    "CLAUDE_TEMPLATE_GLOBAL.md",
    "GATES_GUIDELINES.md",
    "HANDOVER_TEMPLATE.md",
    "SESSION_TOP10.md",
    "settings.json",
    "settings.local.json",
    "skills",
    "agents",
    "commands",
    "hooks",
    "scripts",
    "guides",
    "config",
    "usage.sh",
    "usage-guard.sh",
    "universal-statusline.sh",
    "statusline.sh",
    "code-quality-detector.sh",
    "context-guard.sh",
    "statusbar-theme.conf",
)

ISOLATED_CLAUDE_ITEMS: tuple[str, ...] = (
    ".credentials.json",
    ".claude.json",
    ".claude.json.backup",
    "projects",
    "sessions",
    "history.jsonl",
    "debug",
    "file-history",
    "todos",
    "tasks",
    "session-env",
    "shell-snapshots",
    "cache",
    "backups",
    "downloads",
    "usage-tracking.json",
    "daemon",
    "jobs",
)


def get_paths() -> tuple[Path, Path, Path]:
    """Liefert (real_home, profiles_root, claude_bin) aus Umgebung oder Standardpfaden."""
    real_home = Path(os.environ.get("CLAUDE_PROFILE_REAL_HOME", "/root")).resolve()
    profiles_root = Path(
        os.environ.get("CLAUDE_PROFILE_DIR", str(real_home / ".claude-profiles"))
    ).resolve()
    claude_bin = Path(
        os.environ.get("CLAUDE_PROFILE_BIN", "/root/.nvm/versions/node/v24.10.0/bin/claude")
    )
    return real_home, profiles_root, claude_bin


def collect_shared_items(src_claude: Path) -> list[str]:
    """Sammelt statische Shared-Einträge sowie alle *_GUIDELINES*.md im Stamm-~/.claude."""
    items = list(SHARED_CLAUDE_ITEMS)
    seen = set(items)
    if src_claude.is_dir():
        for entry in sorted(src_claude.iterdir(), key=lambda p: p.name):
            if not entry.is_file():
                continue
            if entry.name.endswith("_GUIDELINES.md") or "_GUIDELINES_" in entry.name:
                if entry.name not in seen and entry.name not in ISOLATED_CLAUDE_ITEMS:
                    items.append(entry.name)
                    seen.add(entry.name)
    return items


def prepare_profile(name: str, real_home: Path, profiles_root: Path) -> Path:
    """Legt ein isoliertes Claude-Code-Profil unter profiles_root/<name> an oder synchronisiert es."""
    validate_profile_name(name)
    ensure_private_dir(profiles_root)
    profile_dir = profiles_root / name
    ensure_private_dir(profile_dir)

    src_claude = real_home / ".claude"
    sync_items(src_claude, profile_dir, collect_shared_items(src_claude))
    assert_isolation(profile_dir, ISOLATED_CLAUDE_ITEMS)
    return profile_dir


def build_child_env(
    profile_name: str,
    profile_dir: Path,
    real_home: Path,
    base_env: dict[str, str] | None = None,
) -> dict[str, str]:
    """Erstellt die isolierte Prozessumgebung für Claude Code über CLAUDE_CONFIG_DIR."""
    env = dict(os.environ if base_env is None else base_env)
    env["HOME"] = str(real_home)
    env["CLAUDE_CONFIG_DIR"] = str(profile_dir)
    env["CLAUDE_PROFILE"] = profile_name
    env["CLAUDE_REAL_HOME"] = str(real_home)
    env.pop("DBUS_SESSION_BUS_ADDRESS", None)
    prepend_local_bin(env, real_home)
    return env


def list_profiles(profiles_root: Path) -> list[tuple[str, bool, bool]]:
    """Liefert (name, has_credentials, has_claude_json) je Profil."""
    rows: list[tuple[str, bool, bool]] = []
    for entry in iter_profile_dirs(profiles_root):
        cred = entry / ".credentials.json"
        cj = entry / ".claude.json"
        has_cred = cred.is_file() and not cred.is_symlink() and cred.stat().st_size > 0
        has_cj = cj.is_file() and not cj.is_symlink()
        rows.append((entry.name, has_cred, has_cj))
    return rows


def print_help() -> None:
    """Gibt die kompakte CLI-Hilfe aus."""
    print(
        "Verwendung:\n"
        "  claude-p <profil> [claude-args...]     Claude Code isoliert mit CLAUDE_CONFIG_DIR starten\n"
        "  claude-p run <profil> [claude-args...] Expliziter Start für beliebigen Profilnamen\n"
        "  claude-p init <profil>                 Profilordner anlegen/synchronisieren\n"
        "  claude-p sync [<profil>]               Symlinks aktualisieren\n"
        "  claude-p list                          Profile & Login-Status anzeigen\n"
        "  claude-p path <profil>                 Profilpfad ausgeben"
    )


def run_profile(
    profile_name: str,
    claude_args: list[str],
    real_home: Path,
    profiles_root: Path,
    claude_bin: Path,
) -> None:
    """Synchronisiert das Profil und startet Claude Code per exec."""
    if not claude_bin.is_file() or not os.access(claude_bin, os.X_OK):
        raise FileNotFoundError(f"Claude-Binary nicht ausführbar: {claude_bin}")
    profile_dir = prepare_profile(profile_name, real_home, profiles_root)
    env = build_child_env(profile_name, profile_dir, real_home)
    os.execvpe(str(claude_bin), [str(claude_bin), *claude_args], env)


def main(argv: list[str] | None = None) -> int:
    """CLI-Einstiegspunkt für claude-p."""
    args = list(sys.argv[1:] if argv is None else argv)
    if not args or args[0] in ("help", "--help", "-h"):
        print_help()
        return 0

    real_home, profiles_root, claude_bin = get_paths()
    cmd = args[0]

    try:
        if cmd == "list":
            rows = list_profiles(profiles_root)
            if not rows:
                print(f"Keine Profile unter {profiles_root} angelegt.")
                return 0
            for name, has_cred, has_cj in rows:
                auth_state = "angemeldet" if has_cred else "nicht angemeldet"
                cj_state = ".claude.json da" if has_cj else "neu"
                print(f"{name:20s}  {auth_state:16s}  ({cj_state})")
            return 0

        if cmd == "init":
            if len(args) != 2:
                print("Fehler: claude-p init <profil>", file=sys.stderr)
                return 2
            path = prepare_profile(args[1], real_home, profiles_root)
            print(f"Profil bereit: {path}")
            return 0

        if cmd == "path":
            if len(args) != 2:
                print("Fehler: claude-p path <profil>", file=sys.stderr)
                return 2
            validate_profile_name(args[1])
            print(profiles_root / args[1])
            return 0

        if cmd == "sync":
            if len(args) == 2:
                path = prepare_profile(args[1], real_home, profiles_root)
                print(f"Synchronisiert: {path}")
                return 0
            if len(args) == 1:
                for name, _, _ in list_profiles(profiles_root):
                    prepare_profile(name, real_home, profiles_root)
                    print(f"Synchronisiert: {profiles_root / name}")
                return 0
            print("Fehler: claude-p sync [<profil>]", file=sys.stderr)
            return 2

        if cmd == "run":
            if len(args) < 2:
                print("Fehler: claude-p run <profil> [claude-args...]", file=sys.stderr)
                return 2
            run_profile(args[1], args[2:], real_home, profiles_root, claude_bin)
            return 0

        run_profile(cmd, args[1:], real_home, profiles_root, claude_bin)
        return 0
    except (ValueError, RuntimeError, FileNotFoundError) as exc:
        print(f"Fehler: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
