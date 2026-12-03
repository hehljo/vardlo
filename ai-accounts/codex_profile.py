#!/usr/bin/env python3
"""Profil-Wrapper für parallele/isolierte Codex-CLI-Konten (`codex-p`)."""

from __future__ import annotations

import os
import re
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from profile_common import (  # noqa: E402
    assert_isolation,
    atomic_write_text,
    ensure_private_dir,
    iter_profile_dirs,
    prepend_local_bin,
    sync_items,
    validate_profile_name,
)

SHARED_CODEX_ITEMS: tuple[str, ...] = (
    "AGENTS.md",
    "skills",
    "skills-disabled",
    "rules",
    "plugins",
    "hooks.json",
    "models_cache.json",
)

ISOLATED_CODEX_ITEMS: tuple[str, ...] = (
    "auth.json",
    "config.toml",
    "installation_id",
    "history.jsonl",
    "sessions",
    "session_index.jsonl",
    "state_5.sqlite",
    "logs_2.sqlite",
    "thread_history_1.sqlite",
    "memories",
    "memories_1.sqlite",
    "queue_1.sqlite",
    "cache",
    "log",
    ".tmp",
    "shell_snapshots",
)

_TOP_STORE_LINE_RE = re.compile(r"^\s*cli_auth_credentials_store\s*=.*$")


def get_paths() -> tuple[Path, Path, Path]:
    """Liefert (real_home, profiles_root, codex_bin) aus Umgebung oder Standardpfaden."""
    real_home = Path(os.environ.get("CODEX_PROFILE_REAL_HOME", "/root")).resolve()
    profiles_root = Path(
        os.environ.get("CODEX_PROFILE_DIR", str(real_home / ".codex-profiles"))
    ).resolve()
    codex_bin = Path(os.environ.get("CODEX_PROFILE_BIN", str(real_home / ".local" / "bin" / "codex")))
    return real_home, profiles_root, codex_bin


def build_isolated_config_toml(src_config: Path) -> str:
    """Übernimmt globale config.toml und erzwingt Top-Level `cli_auth_credentials_store = "file"`."""
    body_lines: list[str] = []
    if src_config.is_file():
        in_top_level = True
        for line in src_config.read_text(encoding="utf-8").splitlines():
            stripped = line.strip()
            if stripped.startswith("["):
                in_top_level = False
            if in_top_level and _TOP_STORE_LINE_RE.match(line):
                continue
            body_lines.append(line)
    header = '# Verwaltet von codex-p: file-Store verhindert Keyring-Kollisionen zwischen Konten.\ncli_auth_credentials_store = "file"\n'
    body = "\n".join(body_lines).lstrip("\n")
    if body:
        return f"{header}\n{body.rstrip()}\n"
    return header


def prepare_profile(name: str, real_home: Path, profiles_root: Path) -> Path:
    """Legt ein isoliertes Codex-Profil unter profiles_root/<name> an oder synchronisiert es."""
    validate_profile_name(name)
    ensure_private_dir(profiles_root)
    profile_dir = profiles_root / name
    ensure_private_dir(profile_dir)

    src_codex = real_home / ".codex"
    sync_items(src_codex, profile_dir, SHARED_CODEX_ITEMS)

    cfg_target = profile_dir / "config.toml"
    if cfg_target.is_symlink():
        cfg_target.unlink()
    atomic_write_text(cfg_target, build_isolated_config_toml(src_codex / "config.toml"), mode=0o600)

    assert_isolation(profile_dir, ISOLATED_CODEX_ITEMS)
    return profile_dir


def build_child_env(
    profile_name: str,
    profile_dir: Path,
    real_home: Path,
    base_env: dict[str, str] | None = None,
) -> dict[str, str]:
    """Erstellt die isolierte Prozessumgebung für Codex."""
    env = dict(os.environ if base_env is None else base_env)
    env["HOME"] = str(real_home)
    env["CODEX_HOME"] = str(profile_dir)
    env["CODEX_PROFILE"] = profile_name
    env["CODEX_REAL_HOME"] = str(real_home)
    # Keyring-Ausweichpfad über D-Bus sperren, damit jedes Profil strikt sein auth.json nutzt.
    env.pop("DBUS_SESSION_BUS_ADDRESS", None)
    prepend_local_bin(env, real_home)
    return env


def list_profiles(profiles_root: Path) -> list[tuple[str, bool, bool]]:
    """Liefert (name, has_auth_json, has_config_toml) je Profil."""
    rows: list[tuple[str, bool, bool]] = []
    for entry in iter_profile_dirs(profiles_root):
        auth_file = entry / "auth.json"
        cfg_file = entry / "config.toml"
        has_auth = auth_file.is_file() and not auth_file.is_symlink() and auth_file.stat().st_size > 0
        has_cfg = cfg_file.is_file() and not cfg_file.is_symlink()
        rows.append((entry.name, has_auth, has_cfg))
    return rows


def print_help() -> None:
    """Gibt die kompakte CLI-Hilfe aus."""
    print(
        "Verwendung:\n"
        "  codex-p <profil> [codex-args...]       Codex isoliert mit CODEX_HOME starten\n"
        "  codex-p run <profil> [codex-args...]   Expliziter Start für beliebigen Profilnamen\n"
        "  codex-p init <profil>                  Profilordner anlegen/synchronisieren\n"
        "  codex-p sync [<profil>]                Symlinks & config.toml aktualisieren\n"
        "  codex-p list                           Profile & Login-Status anzeigen\n"
        "  codex-p path <profil>                  Profilpfad ausgeben"
    )


def run_profile(
    profile_name: str,
    codex_args: list[str],
    real_home: Path,
    profiles_root: Path,
    codex_bin: Path,
) -> None:
    """Synchronisiert das Profil und startet das Codex-Binary per exec."""
    if not codex_bin.is_file() or not os.access(codex_bin, os.X_OK):
        raise FileNotFoundError(f"Codex-Binary nicht ausführbar: {codex_bin}")
    profile_dir = prepare_profile(profile_name, real_home, profiles_root)
    env = build_child_env(profile_name, profile_dir, real_home)
    os.execvpe(str(codex_bin), [str(codex_bin), *codex_args], env)


def main(argv: list[str] | None = None) -> int:
    """CLI-Einstiegspunkt für codex-p."""
    args = list(sys.argv[1:] if argv is None else argv)
    if not args or args[0] in ("help", "--help", "-h"):
        print_help()
        return 0

    real_home, profiles_root, codex_bin = get_paths()
    cmd = args[0]

    try:
        if cmd == "list":
            rows = list_profiles(profiles_root)
            if not rows:
                print(f"Keine Profile unter {profiles_root} angelegt.")
                return 0
            for name, has_auth, has_cfg in rows:
                auth_state = "angemeldet" if has_auth else "nicht angemeldet"
                cfg_state = "config bereit" if has_cfg else "neu"
                print(f"{name:20s}  {auth_state:16s}  ({cfg_state})")
            return 0

        if cmd == "init":
            if len(args) != 2:
                print("Fehler: codex-p init <profil>", file=sys.stderr)
                return 2
            path = prepare_profile(args[1], real_home, profiles_root)
            print(f"Profil bereit: {path}")
            return 0

        if cmd == "path":
            if len(args) != 2:
                print("Fehler: codex-p path <profil>", file=sys.stderr)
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
            print("Fehler: codex-p sync [<profil>]", file=sys.stderr)
            return 2

        if cmd == "run":
            if len(args) < 2:
                print("Fehler: codex-p run <profil> [codex-args...]", file=sys.stderr)
                return 2
            run_profile(args[1], args[2:], real_home, profiles_root, codex_bin)
            return 0

        run_profile(cmd, args[1:], real_home, profiles_root, codex_bin)
        return 0
    except (ValueError, RuntimeError, FileNotFoundError) as exc:
        print(f"Fehler: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
