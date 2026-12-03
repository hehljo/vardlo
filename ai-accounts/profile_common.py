#!/usr/bin/env python3
"""Gemeinsame Profil-Hilfsfunktionen für codex-p und claude-p."""

from __future__ import annotations

import json
import os
import re
import tempfile
from pathlib import Path
from typing import Any

PROFILE_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
RESERVED_NAMES = frozenset({"list", "init", "sync", "path", "run", "help", "--help", "-h"})


def validate_profile_name(name: str) -> str:
    """Validiert den Profilnamen gegen Pfad-Traversal und reservierte Befehle."""
    if not PROFILE_NAME_RE.match(name) or name in RESERVED_NAMES:
        raise ValueError(
            f"Ungültiger Profilname '{name}'. Erlaubt: [A-Za-z0-9][A-Za-z0-9._-]{{0,63}} "
            "(nicht reserviert)."
        )
    return name


def ensure_symlink(link_path: Path, target_path: Path) -> None:
    """Erstellt einen Symlink link_path -> target_path, sofern Ziel existiert und Zielslot frei ist."""
    if not target_path.exists():
        return
    if link_path.is_symlink():
        try:
            if link_path.resolve() == target_path.resolve():
                return
        except OSError:
            pass
        link_path.unlink()
    elif link_path.exists():
        return
    link_path.symlink_to(target_path)


def sync_items(src_dir: Path, dst_dir: Path, names: tuple[str, ...] | list[str]) -> None:
    """Verlinkt alle benannten Elemente von src_dir nach dst_dir."""
    for item_name in names:
        ensure_symlink(dst_dir / item_name, src_dir / item_name)


def assert_isolation(
    profile_dir: Path,
    isolated_items: tuple[str, ...],
    self_contained_symlinks: frozenset[str] = frozenset(),
) -> None:
    """Stellt sicher, dass Zugangsdaten und Sitzungszustände pro Profil keine Symlinks nach außen sind."""
    if profile_dir.is_symlink():
        raise RuntimeError(f"Sicherheitsverstoß: {profile_dir} darf kein Symlink sein.")
    resolved_root = profile_dir.resolve()
    for item in isolated_items:
        candidate = profile_dir / item
        if not candidate.is_symlink():
            continue
        if item in self_contained_symlinks:
            try:
                if candidate.resolve().is_relative_to(resolved_root):
                    continue
            except OSError:
                pass
        raise RuntimeError(
            f"Sicherheitsverstoß: isoliertes Element '{candidate}' darf kein Symlink sein."
        )


def ensure_private_dir(path: Path) -> None:
    """Legt ein Verzeichnis mit strikten 0700-Rechten an, falls es noch nicht existiert."""
    if path.is_symlink():
        raise RuntimeError(f"Sicherheitsverstoß: {path} darf kein Symlink sein.")
    path.mkdir(parents=True, exist_ok=True)
    os.chmod(path, 0o700)


def atomic_write_text(path: Path, text: str, mode: int = 0o600) -> None:
    """Schreibt Text atomar über eine temporäre Datei und setzt Dateirechte."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".tmp_", dir=str(path.parent))
    try:
        os.chmod(tmp_name, mode)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_name, path)
    finally:
        if os.path.exists(tmp_name):
            try:
                os.unlink(tmp_name)
            except OSError:
                pass


def atomic_write_json(path: Path, data: Any, mode: int = 0o600) -> None:
    """Schreibt JSON atomar mit 0600-Rechten."""
    atomic_write_text(path, json.dumps(data, ensure_ascii=False, indent=2) + "\n", mode=mode)


def prepend_local_bin(env: dict[str, str], real_home: Path) -> None:
    """Stellt sicher, dass real_home/.local/bin im PATH enthalten ist."""
    local_bin = str(real_home / ".local" / "bin")
    parts = [p for p in env.get("PATH", "").split(":") if p]
    if local_bin not in parts:
        parts.insert(0, local_bin)
        env["PATH"] = ":".join(parts)


def iter_profile_dirs(profiles_root: Path) -> list[Path]:
    """Liefert alle gültigen Profilordner unterhalb von profiles_root sortiert zurück."""
    if not profiles_root.is_dir():
        return []
    out: list[Path] = []
    for entry in sorted(profiles_root.iterdir(), key=lambda p: p.name):
        if not entry.is_dir() or entry.name.startswith("."):
            continue
        if not PROFILE_NAME_RE.match(entry.name) or entry.name in RESERVED_NAMES:
            continue
        out.append(entry)
    return out
