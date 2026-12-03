#!/usr/bin/env python3
"""Einheitliche Multi-Account-Usage-Engine, Profil-Registry und Auth-Brücke für agy, claude und codex."""

from __future__ import annotations

import argparse
import base64
import binascii
import concurrent.futures
import datetime
import hashlib
import json
import os
import re
import shlex
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from profile_common import (  # noqa: E402
    atomic_write_json,
    iter_profile_dirs,
    validate_profile_name,
)
import claude_profile  # noqa: E402
import codex_profile  # noqa: E402

TOOLS: tuple[str, ...] = ("agy", "claude", "codex")

CLAUDE_USAGE_URL = "https://api.anthropic.com/api/oauth/usage"
CODEX_AUTH_BASE_URL = "https://auth.openai.com"
CODEX_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage"
CODEX_OAUTH_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann"

DEFAULT_CONFIG: dict[str, Any] = {
    "addon_enabled": True,
    "include_default": True,
    "cache_ttl_sec": 60,
    "thresholds": {
        "warn_5h": 75,
        "crit_5h": 90,
        "warn_7d": 85,
        "crit_7d": 95,
    },
    "profiles": {
        "agy": {},
        "claude": {},
        "codex": {},
    },
}

DEFAULT_MODEL_HINTS: dict[str, list[str]] = {
    "agy": [
        "gemini-4-hydrogen-xhigh",
        "gemini-4-hydrogen-high",
        "gemini-4-hydrogen-medium",
        "gemini-3.8-flash-high",
        "gemini-3.8-flash-medium",
    ],
    "claude": [
        "opus",
        "sonnet",
        "haiku",
    ],
    "codex": [
        "gpt-6.2-sol",
        "gpt-6.2-astra",
        "gpt-6.1-sol",
        "gpt-5.6-sol",
    ],
}


def _real_home() -> Path:
    return Path(os.environ.get("AI_ACCOUNTS_REAL_HOME", "/root")).resolve()


def _config_file() -> Path:
    env = os.environ.get("AI_ACCOUNTS_CONFIG", "").strip()
    if env:
        return Path(env)
    return _real_home() / ".config" / "ai-accounts" / "config.json"


def _agy_config_dir() -> Path:
    env = os.environ.get("AGY_CONFIG_DIR", "").strip()
    if env:
        return Path(env)
    return _real_home() / ".gemini" / "config"


def _agy_models_file() -> Path:
    env = os.environ.get("AGY_ACCOUNT_MODELS_FILE", "").strip()
    if env:
        return Path(env)
    return _agy_config_dir() / "account_models.json"


def _cache_dir() -> Path:
    return Path(os.environ.get("AI_USAGE_CACHE_DIR", "/tmp"))


def _slug(value: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]", "_", value) or "default"


def _load_json(path: Path) -> dict[str, Any] | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except (OSError, json.JSONDecodeError):
        return None


def _load_agy_usage_module() -> Any:
    cfg_dir = str(_agy_config_dir())
    if cfg_dir not in sys.path:
        sys.path.insert(0, cfg_dir)
    import agy_usage  # type: ignore[import-not-found]

    return agy_usage


def _load_agy_models_raw() -> dict[str, Any]:
    return _load_json(_agy_models_file()) or {}


def _merge_config(raw: dict[str, Any] | None) -> dict[str, Any]:
    cfg: dict[str, Any] = json.loads(json.dumps(DEFAULT_CONFIG))
    if isinstance(raw, dict):
        if isinstance(raw.get("addon_enabled"), bool):
            cfg["addon_enabled"] = raw["addon_enabled"]
        if isinstance(raw.get("include_default"), bool):
            cfg["include_default"] = raw["include_default"]
        if isinstance(raw.get("cache_ttl_sec"), (int, float)):
            cfg["cache_ttl_sec"] = max(15, min(3600, int(raw["cache_ttl_sec"])))
        th = raw.get("thresholds")
        if isinstance(th, dict):
            for key in ("warn_5h", "crit_5h", "warn_7d", "crit_7d"):
                val = th.get(key)
                if isinstance(val, (int, float)):
                    cfg["thresholds"][key] = max(1, min(100, int(val)))
        profs = raw.get("profiles")
        if isinstance(profs, dict):
            for tool in TOOLS:
                if isinstance(profs.get(tool), dict):
                    cfg["profiles"][tool] = dict(profs[tool])

    # Synchronisiere agy-Metadaten aus account_models.json (Source of Truth für agy).
    agy_raw = _load_agy_models_raw()
    disabled = {
        str(x).strip()
        for x in (agy_raw.get("disabled_accounts") or [])
        if isinstance(x, str) and x.strip()
    }
    agy_profiles = agy_raw.get("profiles") if isinstance(agy_raw.get("profiles"), dict) else {}
    for name in sorted(set(disabled) | set(agy_profiles.keys()) | set(cfg["profiles"]["agy"].keys())):
        cur = dict(cfg["profiles"]["agy"].get(name) or {})
        meta = agy_profiles.get(name) if isinstance(agy_profiles.get(name), dict) else {}
        cur["enabled"] = name not in disabled
        if not cur.get("note") and isinstance(meta.get("note"), str):
            cur["note"] = meta["note"]
        if not cur.get("allowed_models") and isinstance(meta.get("allowed_models"), list):
            cur["allowed_models"] = [str(m) for m in meta["allowed_models"] if isinstance(m, str)]
        tiers = meta.get("tiers") if isinstance(meta.get("tiers"), dict) else {}
        std = tiers.get("standard") if isinstance(tiers.get("standard"), dict) else {}
        gem = std.get("gemini")
        if isinstance(gem, list) and gem and isinstance(gem[0], dict):
            cur.setdefault("default_model", str(gem[0].get("model") or ""))
            cur.setdefault("default_effort", str(gem[0].get("effort") or ""))
        cfg["profiles"]["agy"][name] = cur
    return cfg


def load_config() -> dict[str, Any]:
    """Lädt die zentrale Multi-Account-Konfiguration inklusive agy-Sync."""
    return _merge_config(_load_json(_config_file()))


def save_config(cfg: dict[str, Any]) -> dict[str, Any]:
    """Speichert die zentrale Konfiguration atomar (0600)."""
    merged = _merge_config(cfg)
    atomic_write_json(_config_file(), merged, mode=0o600)
    return merged


def _sync_agy_models_file(name: str, entry: dict[str, Any]) -> None:
    path = _agy_models_file()
    raw = _load_json(path) or {"disabled_accounts": [], "profiles": {}}
    disabled = [
        str(x)
        for x in (raw.get("disabled_accounts") or [])
        if isinstance(x, str) and x.strip()
    ]
    enabled = bool(entry.get("enabled", True))
    if enabled:
        disabled = [x for x in disabled if x != name]
    elif name not in disabled:
        disabled.append(name)
    raw["disabled_accounts"] = disabled

    profiles = raw.get("profiles") if isinstance(raw.get("profiles"), dict) else {}
    if name != "default" or name in profiles:
        cur_p = dict(profiles.get(name) or {})
        if "note" in entry:
            cur_p["note"] = str(entry.get("note") or "")
        if isinstance(entry.get("allowed_models"), list) and entry["allowed_models"]:
            cur_p["allowed_models"] = [str(m) for m in entry["allowed_models"] if str(m).strip()]
        profiles[name] = cur_p
    raw["profiles"] = profiles
    atomic_write_json(path, raw, mode=0o600)


def update_global_config(patch: dict[str, Any]) -> dict[str, Any]:
    """Aktualisiert globale Addon-Einstellungen und Warnschwellen."""
    cfg = load_config()
    if isinstance(patch.get("addon_enabled"), bool):
        cfg["addon_enabled"] = patch["addon_enabled"]
    if isinstance(patch.get("include_default"), bool):
        cfg["include_default"] = patch["include_default"]
    if isinstance(patch.get("cache_ttl_sec"), (int, float)):
        cfg["cache_ttl_sec"] = max(15, min(3600, int(patch["cache_ttl_sec"])))
    if isinstance(patch.get("thresholds"), dict):
        for key in ("warn_5h", "crit_5h", "warn_7d", "crit_7d"):
            val = patch["thresholds"].get(key)
            if isinstance(val, (int, float)):
                cfg["thresholds"][key] = max(1, min(100, int(val)))
    return save_config(cfg)


def update_profile_config(tool: str, name: str, patch: dict[str, Any]) -> dict[str, Any]:
    """Aktualisiert Profil-Metadaten (aktiv/notiz/modell/effort/erlaubte Modelle)."""
    if tool not in TOOLS:
        raise ValueError(f"Unbekanntes Tool: {tool}")
    if name != "default":
        validate_profile_name(name)
    cfg = load_config()
    cur = dict(cfg["profiles"][tool].get(name) or {"enabled": True})
    if isinstance(patch.get("enabled"), bool):
        cur["enabled"] = patch["enabled"]
    if "note" in patch:
        cur["note"] = str(patch.get("note") or "")[:200]
    if "default_model" in patch:
        cur["default_model"] = str(patch.get("default_model") or "")[:100]
    if "default_effort" in patch:
        cur["default_effort"] = str(patch.get("default_effort") or "")[:30]
    if isinstance(patch.get("allowed_models"), list):
        cur["allowed_models"] = [
            str(m).strip() for m in patch["allowed_models"] if isinstance(m, str) and m.strip()
        ]
    cfg["profiles"][tool][name] = cur
    if tool == "agy":
        _sync_agy_models_file(name, cur)
    return save_config(cfg)


def create_profile(tool: str, name: str, patch: dict[str, Any] | None = None) -> dict[str, Any]:
    """Legt ein Profil für das gewählte CLI-Tool an und speichert optional Metadaten."""
    if tool not in TOOLS:
        raise ValueError(f"Unbekanntes Tool: {tool}")
    validate_profile_name(name)
    real_home = _real_home()

    if tool == "codex":
        _, profiles_root, _ = codex_profile.get_paths()
        if "CODEX_PROFILE_DIR" not in os.environ:
            profiles_root = real_home / ".codex-profiles"
        path = codex_profile.prepare_profile(name, real_home, profiles_root)
    elif tool == "claude":
        _, profiles_root, _ = claude_profile.get_paths()
        if "CLAUDE_PROFILE_DIR" not in os.environ:
            profiles_root = real_home / ".claude-profiles"
        path = claude_profile.prepare_profile(name, real_home, profiles_root)
    else:
        agy_bin = real_home / ".local" / "bin" / "agy-profile"
        if not agy_bin.is_file():
            raise FileNotFoundError(f"agy-profile fehlt: {agy_bin}")
        env = dict(os.environ)
        env["AGY_PROFILE_REAL_HOME"] = str(real_home)
        res = subprocess.run(
            [str(agy_bin), "init", name],
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
        )
        if res.returncode != 0:
            raise RuntimeError(res.stderr.strip() or res.stdout.strip() or "agy-profile init fehlgeschlagen")
        agy_root = Path(os.environ.get("AGY_PROFILE_DIR", str(real_home / ".agy-profiles")))
        path = agy_root / name

    if patch:
        update_profile_config(tool, name, patch)
    else:
        update_profile_config(tool, name, {"enabled": True})
    return {"ok": True, "tool": tool, "name": name, "path": str(path)}


def _decode_jwt_claims(token: str | None) -> dict[str, Any]:
    if not isinstance(token, str) or token.count(".") < 2:
        return {}
    try:
        payload = token.split(".", 2)[1]
        padded = payload + "=" * (-len(payload) % 4)
        decoded = base64.urlsafe_b64decode(padded)
        claims = json.loads(decoded)
        return claims if isinstance(claims, dict) else {}
    except (ValueError, UnicodeDecodeError, binascii.Error, json.JSONDecodeError):
        return {}


def _format_duration(minutes: int | None) -> str:
    if minutes is None:
        return "?"
    mins = max(0, int(minutes))
    if mins >= 24 * 60:
        return f"{mins // (24 * 60)}d{(mins % (24 * 60)) // 60:02d}h"
    if mins >= 60:
        return f"{mins // 60}h{mins % 60:02d}min"
    return f"{mins}min"


def _parse_iso_utc(raw: str | None) -> datetime.datetime | None:
    if not isinstance(raw, str) or not raw.strip():
        return None
    norm = raw.strip()
    if norm.endswith("Z"):
        norm = norm[:-1] + "+00:00"
    try:
        dt = datetime.datetime.fromisoformat(norm)
    except ValueError:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=datetime.timezone.utc)
    return dt.astimezone(datetime.timezone.utc)


def _minutes_until(iso_ts: str | None, now: datetime.datetime) -> int | None:
    dt = _parse_iso_utc(iso_ts)
    if not dt:
        return None
    return max(0, int((dt - now).total_seconds() // 60))


def _http_json(
    url: str,
    *,
    method: str = "GET",
    headers: dict[str, str] | None = None,
    json_body: dict[str, Any] | None = None,
    form_body: dict[str, str] | None = None,
    timeout: float = 12.0,
) -> tuple[int, dict[str, Any] | None, str]:
    body_bytes: bytes | None = None
    req_headers = dict(headers or {})
    req_headers.setdefault("User-Agent", "codex-cli/0.173.0")
    req_headers.setdefault("Accept", "application/json")
    if json_body is not None:
        body_bytes = json.dumps(json_body).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")
    elif form_body is not None:
        body_bytes = urllib.parse.urlencode(form_body).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/x-www-form-urlencoded")

    req = urllib.request.Request(url, data=body_bytes, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            try:
                parsed = json.loads(raw)
                return int(resp.status), parsed if isinstance(parsed, dict) else None, ""
            except json.JSONDecodeError:
                return int(resp.status), None, "Ungültiges JSON"
    except urllib.error.HTTPError as err:
        raw_err = ""
        try:
            raw_err = err.read().decode("utf-8", errors="replace")[:200]
        except OSError:
            pass
        return int(err.code), None, raw_err or f"HTTP {err.code}"
    except (urllib.error.URLError, TimeoutError, OSError) as err:
        return 0, None, str(err)[:160]


def _read_cached_usage(cache_path: Path, ttl_sec: int, force: bool) -> tuple[dict[str, Any] | None, bool]:
    cached = _load_json(cache_path)
    if not cached:
        return None, False
    age = time.time() - float(cached.get("_fetched_at", 0.0))
    if not force and age < ttl_sec:
        return cached, False
    return cached, True


def _write_cached_usage(cache_path: Path, payload: dict[str, Any]) -> dict[str, Any]:
    data = dict(payload)
    data["_fetched_at"] = time.time()
    atomic_write_json(cache_path, data, mode=0o600)
    return data


def _build_start_cmd(tool: str, name: str, prof_cfg: dict[str, Any]) -> str:
    base = tool if name == "default" else f"{tool}-p {name}"
    if tool == "agy" and name == "default":
        base = "agy"
    elif tool == "agy":
        base = f"agy-p {name}"
    model = str(prof_cfg.get("default_model") or "").strip()
    effort = str(prof_cfg.get("default_effort") or "").strip()
    parts = [base]
    if model:
        parts.extend(["--model", model])
    if effort and tool in ("agy", "claude"):
        parts.extend(["--effort", effort])
    elif effort and tool == "codex":
        parts.extend(["-c", f'model_reasoning_effort="{effort}"'])
    return " ".join(parts)


def _normalize_window(used_pct: float | None, reset_iso: str | None, now: datetime.datetime, window_minutes: int | None = None) -> dict[str, Any] | None:
    if used_pct is None:
        return None
    mins = _minutes_until(reset_iso, now)
    active = bool(reset_iso)
    return {
        "used_percent": round(float(used_pct), 1),
        "reset_at": reset_iso,
        "reset_minutes": mins,
        "reset_label": _format_duration(mins) if active else "frei",
        "window_minutes": window_minutes,
        "active_window": active,
    }


def _fetch_agy_accounts(cfg: dict[str, Any], force: bool) -> list[dict[str, Any]]:
    agy_usage = _load_agy_usage_module()
    real_home = _real_home()
    profiles_root = Path(os.environ.get("AGY_PROFILE_DIR", str(real_home / ".agy-profiles")))
    include_default = bool(cfg.get("include_default", True))
    agy_data = agy_usage.fetch_all_accounts(force=force)
    active_map = {a["name"]: a for a in agy_data.get("accounts") or []}
    health = agy_usage.load_account_health()

    specs: list[tuple[str, str]] = []
    if include_default or "default" in active_map or (real_home / ".gemini" / "antigravity-cli" / "antigravity-oauth-token").is_file():
        specs.append(("default", "agy"))
    for pdir in iter_profile_dirs(profiles_root):
        specs.append((pdir.name, f"agy-p {pdir.name}"))

    rows: list[dict[str, Any]] = []
    active_agy = os.environ.get("AGY_PROFILE", "")
    for name, cli_cmd in specs:
        prof_cfg = cfg["profiles"]["agy"].get(name) or {}
        enabled = bool(prof_cfg.get("enabled", True))
        rec = active_map.get(name)
        tok_path = (
            real_home / ".gemini" / "antigravity-cli" / "antigravity-oauth-token"
            if name == "default"
            else profiles_root / name / ".gemini" / "antigravity-cli" / "antigravity-oauth-token"
        )
        tok_json = _load_json(tok_path) if tok_path.is_file() else None
        email = str((tok_json or {}).get("id_token_email") or "")

        if not enabled:
            rows.append({
                "tool": "agy",
                "name": name,
                "cli_cmd": cli_cmd,
                "start_cmd": _build_start_cmd("agy", name, prof_cfg),
                "enabled": False,
                "active": False,
                "status": "disabled",
                "status_label": "deaktiviert",
                "email": email,
                "plan": "",
                "note": str(prof_cfg.get("note") or ""),
                "default_model": str(prof_cfg.get("default_model") or ""),
                "default_effort": str(prof_cfg.get("default_effort") or ""),
                "allowed_models": prof_cfg.get("allowed_models") or [],
                "pools": {},
                "error": "",
            })
            continue

        if not rec:
            has_tok = tok_path.is_file() and tok_path.stat().st_size > 0
            rows.append({
                "tool": "agy",
                "name": name,
                "cli_cmd": cli_cmd,
                "start_cmd": _build_start_cmd("agy", name, prof_cfg),
                "enabled": True,
                "active": False,
                "status": "unauthenticated" if not has_tok else "error",
                "status_label": "nicht angemeldet" if not has_tok else "kein Token",
                "email": email,
                "plan": "",
                "note": str(prof_cfg.get("note") or ""),
                "default_model": str(prof_cfg.get("default_model") or ""),
                "default_effort": str(prof_cfg.get("default_effort") or ""),
                "allowed_models": prof_cfg.get("allowed_models") or [],
                "pools": {},
                "error": "",
            })
            continue

        snap = rec.get("snapshot") or {}
        pools_raw = snap.get("pools") or {}
        pools_out: dict[str, Any] = {}
        for pkey, pval in pools_raw.items():
            if not isinstance(pval, dict):
                continue
            w5 = pval.get("5h")
            ww = pval.get("weekly")
            pools_out[pkey] = {
                "5h": {
                    "used_percent": w5.get("used_percent"),
                    "reset_at": w5.get("reset_time"),
                    "reset_minutes": w5.get("reset_minutes"),
                    "reset_label": _format_duration(w5.get("reset_minutes")) if w5.get("active_window") else "frei",
                    "active_window": bool(w5.get("active_window")),
                } if isinstance(w5, dict) else None,
                "weekly": {
                    "used_percent": ww.get("used_percent"),
                    "reset_at": ww.get("reset_time"),
                    "reset_minutes": ww.get("reset_minutes"),
                    "reset_label": _format_duration(ww.get("reset_minutes")) if ww.get("active_window") else "frei",
                    "active_window": bool(ww.get("active_window")),
                } if isinstance(ww, dict) else None,
            }

        blocked = bool(rec.get("blocked") or name in health)
        err = str(snap.get("error") or rec.get("blocked_reason") or "")
        status = "blocked" if blocked else ("stale" if snap.get("stale") else ("ok" if pools_out else "error"))
        rows.append({
            "tool": "agy",
            "name": name,
            "cli_cmd": cli_cmd,
            "start_cmd": _build_start_cmd("agy", name, prof_cfg),
            "enabled": True,
            "active": bool(active_agy and name == active_agy),
            "status": status,
            "status_label": {"ok": "bereit", "stale": "Cache", "blocked": "gesperrt", "error": "Fehler"}.get(status, status),
            "email": str(snap.get("email") or email),
            "plan": str(snap.get("tier") or ""),
            "note": str(prof_cfg.get("note") or ""),
            "default_model": str(prof_cfg.get("default_model") or ""),
            "default_effort": str(prof_cfg.get("default_effort") or ""),
            "allowed_models": prof_cfg.get("allowed_models") or [],
            "pools": pools_out,
            "error": err,
        })
    return rows


def _fetch_one_claude(spec: dict[str, Any], cfg: dict[str, Any], force: bool) -> dict[str, Any]:
    name = spec["name"]
    cli_cmd = spec["cli_cmd"]
    cdir: Path = spec["dir"]
    prof_cfg = cfg["profiles"]["claude"].get(name) or {}
    enabled = bool(prof_cfg.get("enabled", True))

    cred_path = cdir / ".credentials.json"
    cj_path = cdir / ".claude.json"
    cj = _load_json(cj_path) or {}
    oauth_acc = cj.get("oauthAccount") if isinstance(cj.get("oauthAccount"), dict) else {}
    email = str(oauth_acc.get("emailAddress") or "")
    cred = _load_json(cred_path) or {}
    oauth = cred.get("claudeAiOauth") if isinstance(cred.get("claudeAiOauth"), dict) else cred
    plan = str(oauth.get("subscriptionType") or oauth_acc.get("billingType") or "")
    token = str(oauth.get("accessToken") or "").strip()

    base = {
        "tool": "claude",
        "name": name,
        "cli_cmd": cli_cmd,
        "start_cmd": _build_start_cmd("claude", name, prof_cfg),
        "enabled": enabled,
        "active": name == os.environ.get("CLAUDE_PROFILE", ""),
        "email": email,
        "plan": plan,
        "note": str(prof_cfg.get("note") or ""),
        "default_model": str(prof_cfg.get("default_model") or ""),
        "default_effort": str(prof_cfg.get("default_effort") or ""),
        "allowed_models": prof_cfg.get("allowed_models") or [],
        "pools": {},
        "error": "",
    }
    if not enabled:
        return {**base, "status": "disabled", "status_label": "deaktiviert"}
    if not token:
        return {**base, "status": "unauthenticated", "status_label": "nicht angemeldet"}

    cache_path = _cache_dir() / f".ai_usage_cache_claude_{_slug(name)}.json"
    ttl = int(cfg.get("cache_ttl_sec", 60))
    cached, need_fetch = _read_cached_usage(cache_path, ttl, force)
    payload = cached
    stale = False
    err = ""

    if need_fetch or payload is None:
        code, resp, http_err = _http_json(
            CLAUDE_USAGE_URL,
            headers={
                "Authorization": f"Bearer {token}",
                "anthropic-beta": "oauth-2025-04-20",
                "User-Agent": "ai-account-hub/1.0",
            },
        )
        if code == 200 and resp:
            payload = _write_cached_usage(cache_path, resp)
        elif code in (401, 403):
            return {**base, "status": "expired", "status_label": "Token abgelaufen", "error": http_err or f"HTTP {code}"}
        elif cached is not None:
            payload = cached
            stale = True
            err = http_err or f"HTTP {code}"
        else:
            return {**base, "status": "error", "status_label": "Fehler", "error": http_err or f"HTTP {code}"}

    now = datetime.datetime.now(datetime.timezone.utc)
    fh = payload.get("five_hour") if isinstance(payload, dict) and isinstance(payload.get("five_hour"), dict) else None
    sd = payload.get("seven_day") if isinstance(payload, dict) and isinstance(payload.get("seven_day"), dict) else None
    w5 = _normalize_window(fh.get("utilization") if fh else None, fh.get("resets_at") if fh else None, now, 300)
    ww = _normalize_window(sd.get("utilization") if sd else None, sd.get("resets_at") if sd else None, now, 10080)
    pools = {"primary": {"5h": w5, "weekly": ww}} if (w5 or ww) else {}

    status = "stale" if stale else ("ok" if pools else "error")
    return {
        **base,
        "status": status,
        "status_label": "Cache" if stale else ("bereit" if pools else "Fehler"),
        "pools": pools,
        "error": err,
    }


def _fetch_claude_accounts(cfg: dict[str, Any], force: bool) -> list[dict[str, Any]]:
    real_home = _real_home()
    profiles_root = Path(os.environ.get("CLAUDE_PROFILE_DIR", str(real_home / ".claude-profiles")))
    specs: list[dict[str, Any]] = []
    if cfg.get("include_default", True) and (real_home / ".claude").is_dir():
        specs.append({"name": "default", "cli_cmd": "claude", "dir": real_home / ".claude"})
    for pdir in iter_profile_dirs(profiles_root):
        specs.append({"name": pdir.name, "cli_cmd": f"claude-p {pdir.name}", "dir": pdir})
    if not specs:
        return []
    workers = max(1, min(4, len(specs)))
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        return list(pool.map(lambda s: _fetch_one_claude(s, cfg, force), specs))


def _extract_codex_auth(auth_data: dict[str, Any]) -> dict[str, Any]:
    tokens = auth_data.get("tokens") if isinstance(auth_data.get("tokens"), dict) else auth_data
    access = str(tokens.get("access_token") or "")
    refresh = str(tokens.get("refresh_token") or "")
    id_tok = str(tokens.get("id_token") or "")
    account_id = str(tokens.get("account_id") or "")
    api_key = str(auth_data.get("OPENAI_API_KEY") or "").strip()

    claims = _decode_jwt_claims(id_tok) or _decode_jwt_claims(access)
    auth_ns = claims.get("https://api.openai.com/auth")
    prof_ns = claims.get("https://api.openai.com/profile")
    auth_ns = auth_ns if isinstance(auth_ns, dict) else {}
    prof_ns = prof_ns if isinstance(prof_ns, dict) else {}
    access_claims = _decode_jwt_claims(access)
    exp = access_claims.get("exp")

    return {
        "access_token": access,
        "refresh_token": refresh,
        "id_token": id_tok,
        "account_id": account_id or str(auth_ns.get("chatgpt_account_id") or ""),
        "email": str(claims.get("email") or prof_ns.get("email") or ""),
        "plan": str(auth_ns.get("chatgpt_plan_type") or ""),
        "expires_at": float(exp) if isinstance(exp, (int, float)) else 0.0,
        "api_key": api_key,
        "auth_mode": str(auth_data.get("auth_mode") or ""),
    }


def _refresh_codex_auth_file(auth_path: Path, auth_raw: dict[str, Any], parsed: dict[str, Any]) -> dict[str, Any] | None:
    refresh_token = parsed.get("refresh_token") or ""
    if not refresh_token:
        return None
    code, tokens, _err = _http_json(
        f"{CODEX_AUTH_BASE_URL}/oauth/token",
        method="POST",
        form_body={
            "client_id": CODEX_OAUTH_CLIENT_ID,
            "grant_type": "refresh_token",
            "refresh_token": refresh_token,
        },
        timeout=15.0,
    )
    if code != 200 or not tokens or not isinstance(tokens.get("access_token"), str):
        return None
    new_access = tokens["access_token"]
    new_refresh = str(tokens.get("refresh_token") or refresh_token)
    new_id = str(tokens.get("id_token") or parsed.get("id_token") or "")
    meta = _extract_codex_auth({"tokens": {"access_token": new_access, "refresh_token": new_refresh, "id_token": new_id, "account_id": parsed.get("account_id", "")}})
    updated = dict(auth_raw)
    updated["auth_mode"] = updated.get("auth_mode") or "chatgpt"
    updated.setdefault("OPENAI_API_KEY", None)
    updated["tokens"] = {
        "id_token": new_id,
        "access_token": new_access,
        "refresh_token": new_refresh,
        "account_id": meta["account_id"] or parsed.get("account_id", ""),
    }
    updated["last_refresh"] = datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")
    atomic_write_json(auth_path, updated, mode=0o600)
    return meta


def _check_codex_keyring_default(real_home: Path) -> bool:
    codex_bin = real_home / ".local" / "bin" / "codex"
    if not codex_bin.is_file():
        return False
    env = dict(os.environ)
    env["HOME"] = str(real_home)
    env["CODEX_HOME"] = str(real_home / ".codex")
    try:
        res = subprocess.run([str(codex_bin), "login", "status"], env=env, capture_output=True, text=True, timeout=5)
        out = (res.stdout + res.stderr).lower()
        return res.returncode == 0 and "logged in" in out
    except (OSError, subprocess.SubprocessError):
        return False


def _fetch_one_codex(spec: dict[str, Any], cfg: dict[str, Any], force: bool) -> dict[str, Any]:
    name = spec["name"]
    cli_cmd = spec["cli_cmd"]
    cdir: Path = spec["dir"]
    prof_cfg = cfg["profiles"]["codex"].get(name) or {}
    enabled = bool(prof_cfg.get("enabled", True))

    base = {
        "tool": "codex",
        "name": name,
        "cli_cmd": cli_cmd,
        "start_cmd": _build_start_cmd("codex", name, prof_cfg),
        "enabled": enabled,
        "active": name == os.environ.get("CODEX_PROFILE", ""),
        "email": "",
        "plan": "",
        "note": str(prof_cfg.get("note") or ""),
        "default_model": str(prof_cfg.get("default_model") or ""),
        "default_effort": str(prof_cfg.get("default_effort") or ""),
        "allowed_models": prof_cfg.get("allowed_models") or [],
        "pools": {},
        "error": "",
    }
    if not enabled:
        return {**base, "status": "disabled", "status_label": "deaktiviert"}

    auth_path = cdir / "auth.json"
    auth_raw = _load_json(auth_path)
    if not auth_raw:
        if name == "default" and _check_codex_keyring_default(_real_home()):
            return {
                **base,
                "status": "keyring_only",
                "status_label": "Keyring-Login",
                "error": "Login liegt im System-Keyring statt auth.json — für Multi-Account-Usage als Datei speichern oder neues codex-p Profil nutzen.",
            }
        return {**base, "status": "unauthenticated", "status_label": "nicht angemeldet"}

    parsed = _extract_codex_auth(auth_raw)
    base["email"] = parsed["email"]
    base["plan"] = parsed["plan"]

    if not parsed["access_token"] and parsed["api_key"]:
        return {**base, "status": "api_key", "status_label": "API-Key", "plan": "api"}
    if not parsed["access_token"]:
        return {**base, "status": "unauthenticated", "status_label": "nicht angemeldet"}

    if parsed["expires_at"] and time.time() >= parsed["expires_at"] - 300:
        refreshed = _refresh_codex_auth_file(auth_path, auth_raw, parsed)
        if refreshed:
            parsed = refreshed
            base["email"] = parsed["email"] or base["email"]
            base["plan"] = parsed["plan"] or base["plan"]

    cache_path = _cache_dir() / f".ai_usage_cache_codex_{_slug(name)}.json"
    ttl = int(cfg.get("cache_ttl_sec", 60))
    cached, need_fetch = _read_cached_usage(cache_path, ttl, force)
    payload = cached
    stale = False
    err = ""

    if need_fetch or payload is None:
        headers = {
            "Authorization": f"Bearer {parsed['access_token']}",
            "User-Agent": "ai-account-hub/1.0",
        }
        if parsed["account_id"]:
            headers["ChatGPT-Account-Id"] = parsed["account_id"]
        code, resp, http_err = _http_json(CODEX_USAGE_URL, headers=headers)
        if code in (401, 403) and parsed["refresh_token"]:
            refreshed = _refresh_codex_auth_file(auth_path, auth_raw, parsed)
            if refreshed:
                parsed = refreshed
                headers["Authorization"] = f"Bearer {parsed['access_token']}"
                if parsed["account_id"]:
                    headers["ChatGPT-Account-Id"] = parsed["account_id"]
                code, resp, http_err = _http_json(CODEX_USAGE_URL, headers=headers)

        if code == 200 and resp:
            payload = _write_cached_usage(cache_path, resp)
        elif code in (401, 403):
            return {**base, "status": "expired", "status_label": "Token abgelaufen", "error": http_err or f"HTTP {code}"}
        elif cached is not None:
            payload = cached
            stale = True
            err = http_err or f"HTTP {code}"
        else:
            return {**base, "status": "error", "status_label": "Fehler", "error": http_err or f"HTTP {code}"}

    now = datetime.datetime.now(datetime.timezone.utc)
    if isinstance(payload.get("plan_type"), str) and payload["plan_type"]:
        base["plan"] = payload["plan_type"]

    rl = payload.get("rate_limit") if isinstance(payload, dict) and isinstance(payload.get("rate_limit"), dict) else {}
    pwin = rl.get("primary_window") if isinstance(rl.get("primary_window"), dict) else None
    swin = rl.get("secondary_window") if isinstance(rl.get("secondary_window"), dict) else None

    def _unix_iso(ts: Any) -> str | None:
        if not isinstance(ts, (int, float)):
            return None
        return datetime.datetime.fromtimestamp(ts, tz=datetime.timezone.utc).isoformat()

    def _win_mins(w: dict[str, Any] | None) -> int | None:
        if not w or not isinstance(w.get("limit_window_seconds"), (int, float)):
            return None
        return int((float(w["limit_window_seconds"]) + 59) // 60)

    w5 = _normalize_window(
        pwin.get("used_percent") if pwin else None,
        _unix_iso(pwin.get("reset_at")) if pwin else None,
        now,
        _win_mins(pwin),
    )
    ww = _normalize_window(
        swin.get("used_percent") if swin else None,
        _unix_iso(swin.get("reset_at")) if swin else None,
        now,
        _win_mins(swin),
    )
    pools = {"primary": {"5h": w5, "weekly": ww}} if (w5 or ww) else {}

    credits = payload.get("credits") if isinstance(payload.get("credits"), dict) else {}
    reset_credits = payload.get("rate_limit_reset_credits") if isinstance(payload.get("rate_limit_reset_credits"), dict) else {}

    status = "stale" if stale else ("ok" if pools else "error")
    return {
        **base,
        "status": status,
        "status_label": "Cache" if stale else ("bereit" if pools else "Fehler"),
        "pools": pools,
        "credit_balance": credits.get("balance"),
        "available_reset_credits": reset_credits.get("available_count"),
        "error": err,
    }


def _fetch_codex_accounts(cfg: dict[str, Any], force: bool) -> list[dict[str, Any]]:
    real_home = _real_home()
    profiles_root = Path(os.environ.get("CODEX_PROFILE_DIR", str(real_home / ".codex-profiles")))
    specs: list[dict[str, Any]] = []
    if cfg.get("include_default", True) and (real_home / ".codex").is_dir():
        specs.append({"name": "default", "cli_cmd": "codex", "dir": real_home / ".codex"})
    for pdir in iter_profile_dirs(profiles_root):
        specs.append({"name": pdir.name, "cli_cmd": f"codex-p {pdir.name}", "dir": pdir})
    if not specs:
        return []
    workers = max(1, min(4, len(specs)))
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        return list(pool.map(lambda s: _fetch_one_codex(s, cfg, force), specs))


def _profiles_root(tool: str, real_home: Path) -> Path:
    if tool == "agy":
        return Path(os.environ.get("AGY_PROFILE_DIR", str(real_home / ".agy-profiles")))
    if tool == "claude":
        return Path(os.environ.get("CLAUDE_PROFILE_DIR", str(real_home / ".claude-profiles")))
    return Path(os.environ.get("CODEX_PROFILE_DIR", str(real_home / ".codex-profiles")))


def _herdr_agent_snapshot(real_home: Path) -> dict[str, dict[str, Any]]:
    herdr_sock = real_home / ".config" / "herdr" / "herdr.sock"
    if os.environ.get("HERDR_ENV") != "1" and not herdr_sock.exists():
        return {}
    try:
        env = dict(os.environ)
        env.setdefault("HOME", str(real_home))
        res = subprocess.run(
            ["herdr", "agent", "list"],
            capture_output=True,
            text=True,
            timeout=1.5,
            env=env,
        )
        if res.returncode != 0 or not res.stdout.strip():
            return {}
        data = json.loads(res.stdout)
        agents = ((data.get("result") or {}).get("agents")) or []
        by_pane: dict[str, dict[str, Any]] = {}
        for item in agents:
            if not isinstance(item, dict):
                continue
            pid_str = str(item.get("pane_id") or "").strip()
            if pid_str:
                by_pane[pid_str] = item
        return by_pane
    except Exception:  # noqa: BLE001
        return {}


def _resolve_session_account(tool: str, env_map: dict[str, str], real_home: Path) -> str:
    env_key = {"agy": "AGY_PROFILE", "claude": "CLAUDE_PROFILE", "codex": "CODEX_PROFILE"}[tool]
    explicit = (env_map.get(env_key) or "").strip()
    if explicit:
        return explicit

    path_key = {"agy": "HOME", "claude": "CLAUDE_CONFIG_DIR", "codex": "CODEX_HOME"}[tool]
    raw_dir = (env_map.get(path_key) or "").strip()
    if raw_dir:
        try:
            resolved = Path(raw_dir).resolve()
            root = _profiles_root(tool, real_home).resolve()
            if resolved.parent == root and resolved.name:
                return resolved.name
        except OSError:
            pass
    return "default"


def _parse_cmdline_args(entry: Path) -> list[str]:
    raw = (entry / "cmdline").read_bytes()
    if not raw:
        return []
    return [part.decode("utf-8", errors="replace") for part in raw.split(b"\x00") if part]


def _extract_model_from_args(args: list[str]) -> str:
    for idx, tok in enumerate(args[1:], start=1):
        if tok in ("--model", "-m") and idx + 1 < len(args):
            return args[idx + 1].strip()
        if tok.startswith("--model="):
            return tok.split("=", 1)[1].strip()
    return ""


def _is_helper_process(tool: str, args: list[str]) -> bool:
    if not args:
        return True
    if tool == "codex" and len(args) >= 2 and args[1] in ("app-server", "app-server-daemon", "exec-server"):
        return True
    return False


def discover_running_sessions(proc_root: Path | None = None) -> list[dict[str, Any]]:
    """Ermittelt laufende agy-, claude- und codex-Prozesse samt Profilkonto und Herdr-Status."""
    override = os.environ.get("AI_RUNTIME_SESSIONS_JSON", "").strip()
    if override:
        try:
            parsed = json.loads(override)
            if isinstance(parsed, list):
                return [dict(item) for item in parsed if isinstance(item, dict)]
        except Exception:  # noqa: BLE001
            return []

    real_home = _real_home()
    herdr_map = _herdr_agent_snapshot(real_home)
    proc_dir = proc_root or Path("/proc")
    if not proc_dir.is_dir():
        return []

    sessions: list[dict[str, Any]] = []
    seen_pane_tools: set[tuple[str, str]] = set()
    for entry in proc_dir.iterdir():
        if not entry.name.isdigit():
            continue
        try:
            comm = (entry / "comm").read_text(encoding="utf-8", errors="replace").strip()
            if comm not in TOOLS:
                continue
            args = _parse_cmdline_args(entry)
            if _is_helper_process(comm, args):
                continue
            raw_env = (entry / "environ").read_bytes().split(b"\x00")
            env_map: dict[str, str] = {}
            for pair in raw_env:
                if b"=" in pair:
                    k, v = pair.split(b"=", 1)
                    env_map[k.decode("utf-8", errors="replace")] = v.decode("utf-8", errors="replace")

            pane_id = env_map.get("HERDR_PANE_ID", "").strip()
            if pane_id and (comm, pane_id) in seen_pane_tools:
                continue
            if pane_id:
                seen_pane_tools.add((comm, pane_id))

            herdr_info = herdr_map.get(pane_id, {})
            cwd = ""
            try:
                cwd = os.readlink(entry / "cwd")
            except OSError:
                cwd = str(herdr_info.get("cwd") or "")

            account = _resolve_session_account(comm, env_map, real_home)
            status = str(herdr_info.get("agent_status") or ("idle" if pane_id and pane_id in herdr_map else "working"))
            sessions.append(
                {
                    "tool": comm,
                    "account": account,
                    "profile": account,
                    "pid": int(entry.name),
                    "pane_id": pane_id,
                    "tab_id": env_map.get("HERDR_TAB_ID", "").strip() or str(herdr_info.get("tab_id") or ""),
                    "workspace_id": env_map.get("HERDR_WORKSPACE_ID", "").strip() or str(herdr_info.get("workspace_id") or ""),
                    "tmux_pane": env_map.get("TMUX_PANE", "").strip(),
                    "cwd": cwd,
                    "model": _extract_model_from_args(args),
                    "title": str(herdr_info.get("terminal_title_stripped") or ""),
                    "status": status,
                    "subagent": env_map.get("AGY_SUBAGENT") == "1",
                }
            )
        except OSError:
            continue

    sessions.sort(key=lambda s: (str(s.get("tool") or ""), str(s.get("account") or ""), int(s.get("pid") or 0)))
    return sessions


def _score_account(acc: dict[str, Any]) -> tuple[float, float] | None:
    if not acc.get("enabled") or acc.get("status") not in ("ok", "stale"):
        return None
    pools = acc.get("pools") or {}
    if acc["tool"] == "agy":
        pool = pools.get("gemini") or next(iter(pools.values()), None)
    else:
        pool = pools.get("primary") or next(iter(pools.values()), None)
    if not isinstance(pool, dict):
        return None
    w5 = pool.get("5h") or {}
    ww = pool.get("weekly") or {}
    u5 = float(w5.get("used_percent", 100.0)) if w5 else float(ww.get("used_percent", 100.0))
    u7 = float(ww.get("used_percent", 0.0)) if ww else 0.0
    return (u5, u7)


def _enrich_availability(acc: dict[str, Any]) -> None:
    sc = _score_account(acc)
    if sc is None:
        acc["available"] = False
        acc["exhausted"] = False
        return
    u5, u7 = sc
    exhausted = u5 >= 98.0 or u7 >= 98.0
    acc["available"] = not exhausted
    acc["exhausted"] = exhausted
    if exhausted and acc.get("status") in ("ok", "stale"):
        acc["status_label"] = "Limit erreicht"


def _recommend_for_tool(accounts: list[dict[str, Any]]) -> dict[str, Any] | None:
    best: tuple[tuple[float, float], dict[str, Any]] | None = None
    for acc in accounts:
        if not acc.get("available"):
            continue
        sc = _score_account(acc)
        if sc is None:
            continue
        if best is None or sc < best[0]:
            best = (sc, acc)
    if not best:
        return None
    sc, acc = best
    return {
        "name": acc["name"],
        "cli_cmd": acc["cli_cmd"],
        "start_cmd": acc["start_cmd"],
        "used_5h": sc[0],
        "used_7d": sc[1],
    }


def fetch_status(tool_filter: str = "", force: bool = False) -> dict[str, Any]:
    """Fragt dynamisch alle vorhandenen Konten über agy, claude und codex parallel ab."""
    cfg = load_config()
    selected = (tool_filter,) if tool_filter in TOOLS else TOOLS

    results: dict[str, list[dict[str, Any]]] = {t: [] for t in TOOLS}
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        futs: dict[str, concurrent.futures.Future[list[dict[str, Any]]]] = {}
        if "agy" in selected:
            futs["agy"] = pool.submit(_fetch_agy_accounts, cfg, force)
        if "claude" in selected:
            futs["claude"] = pool.submit(_fetch_claude_accounts, cfg, force)
        if "codex" in selected:
            futs["codex"] = pool.submit(_fetch_codex_accounts, cfg, force)
        for t, fut in futs.items():
            try:
                results[t] = fut.result()
            except Exception as exc:  # noqa: BLE001
                results[t] = []
                cfg.setdefault("_errors", {})[t] = str(exc)[:180]

    sessions = discover_running_sessions()
    if tool_filter in TOOLS:
        sessions = [s for s in sessions if s.get("tool") == tool_filter]

    session_map: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for sess in sessions:
        key = (str(sess.get("tool") or ""), str(sess.get("account") or ""))
        session_map.setdefault(key, []).append(sess)

    for t in TOOLS:
        for acc in results[t]:
            _enrich_availability(acc)
            acc_sessions = session_map.get((t, acc["name"]), [])
            acc["running_sessions"] = acc_sessions
            if acc_sessions:
                acc["active"] = True

    recommendations = {t: _recommend_for_tool(results[t]) for t in TOOLS}

    return {
        "ts": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "config": {
            "addon_enabled": cfg["addon_enabled"],
            "include_default": cfg["include_default"],
            "cache_ttl_sec": cfg["cache_ttl_sec"],
            "thresholds": cfg["thresholds"],
            "model_hints": DEFAULT_MODEL_HINTS,
            "herdr_available": _herdr_available(_real_home()),
            "workspaces": _herdr_workspaces(_real_home()),
        },
        "tools": results,
        "recommendations": recommendations,
        "sessions": sessions,
    }


def _herdr_available(real_home: Path) -> bool:
    return os.environ.get("HERDR_ENV") == "1" or (real_home / ".config" / "herdr" / "herdr.sock").exists()


def _herdr_workspaces(real_home: Path) -> list[dict[str, Any]]:
    if not _herdr_available(real_home):
        return []
    try:
        env = dict(os.environ)
        env.setdefault("HOME", str(real_home))
        res = subprocess.run(
            ["herdr", "workspace", "list"],
            capture_output=True,
            text=True,
            timeout=1.5,
            env=env,
        )
        if res.returncode != 0 or not res.stdout.strip():
            return []
        data = json.loads(res.stdout)
        ws_list = ((data.get("result") or {}).get("workspaces")) or []
        out: list[dict[str, Any]] = []
        for ws in ws_list:
            if not isinstance(ws, dict) or not ws.get("workspace_id"):
                continue
            out.append(
                {
                    "workspace_id": str(ws["workspace_id"]),
                    "label": str(ws.get("label") or ws["workspace_id"]),
                    "focused": bool(ws.get("focused")),
                }
            )
        return out
    except Exception:  # noqa: BLE001
        return []


_SAFE_ARG_RE = re.compile(r"^[A-Za-z0-9._:/-]+$")


def herdr_launch_session(
    tool: str,
    name: str,
    *,
    cwd: str = "",
    model: str = "",
    effort: str = "",
    workspace_id: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Startet eine neue CLI-Session für das gewählte Profil in einem Herdr-Tab."""
    if tool not in TOOLS:
        raise ValueError(f"Unbekanntes Tool '{tool}'")
    prof_name = name.strip()
    if prof_name != "default":
        validate_profile_name(prof_name)

    real_home = _real_home()
    target_cwd = Path(cwd.strip() or str(real_home)).resolve()
    try:
        inside_home = target_cwd.is_relative_to(real_home)
    except AttributeError:
        inside_home = str(target_cwd).startswith(str(real_home))
    if not inside_home:
        raise ValueError("Arbeitsverzeichnis muss innerhalb des Home-Verzeichnisses liegen")
    if not target_cwd.is_dir():
        raise ValueError(f"Arbeitsverzeichnis existiert nicht: {target_cwd}")

    model_s = model.strip()
    effort_s = effort.strip()
    ws_s = workspace_id.strip()
    for val, label in ((model_s, "Modell"), (effort_s, "Effort"), (ws_s, "Workspace")):
        if val and not _SAFE_ARG_RE.match(val):
            raise ValueError(f"Ungültiges Zeichen in {label}")

    if prof_name == "default":
        argv = [tool]
    else:
        argv = [f"{tool}-p", prof_name]
    if model_s:
        argv.extend(["-m" if tool == "codex" else "--model", model_s])
    if effort_s and tool in ("agy", "claude"):
        argv.extend(["--effort", effort_s])

    cmd_str = shlex.join(argv)
    if dry_run:
        return {
            "ok": True,
            "dry_run": True,
            "tool": tool,
            "name": prof_name,
            "cwd": str(target_cwd),
            "workspace_id": ws_s,
            "command": cmd_str,
        }

    if not _herdr_available(real_home):
        raise RuntimeError("Herdr-Socket nicht gefunden — läuft Herdr auf diesem Host?")

    env = dict(os.environ)
    env.setdefault("HOME", str(real_home))
    if not ws_s:
        workspaces = _herdr_workspaces(real_home)
        focused = next((w for w in workspaces if w.get("focused")), None)
        picked = focused or (workspaces[0] if workspaces else None)
        if not picked:
            raise RuntimeError("Kein aktiver Herdr-Workspace gefunden")
        ws_s = str(picked["workspace_id"])

    label = f"{tool}:{prof_name}"
    tab_res = subprocess.run(
        ["herdr", "tab", "create", "--workspace", ws_s, "--cwd", str(target_cwd), "--label", label, "--no-focus"],
        capture_output=True,
        text=True,
        timeout=10,
        env=env,
    )
    if tab_res.returncode != 0:
        err = (tab_res.stderr or tab_res.stdout or "herdr tab create fehlgeschlagen").strip()[-200:]
        raise RuntimeError(err)

    tab_data = json.loads(tab_res.stdout or "{}")
    res_obj = tab_data.get("result") or {}
    tab_id = str((res_obj.get("tab") or {}).get("tab_id") or "")
    pane_id = str((res_obj.get("root_pane") or {}).get("pane_id") or "")
    if not pane_id:
        raise RuntimeError("Herdr lieferte keine Pane-ID zurück")

    time.sleep(0.25)
    run_res = subprocess.run(
        ["herdr", "pane", "run", pane_id, cmd_str],
        capture_output=True,
        text=True,
        timeout=10,
        env=env,
    )
    if run_res.returncode != 0:
        err = (run_res.stderr or run_res.stdout or "herdr pane run fehlgeschlagen").strip()[-200:]
        raise RuntimeError(err)

    return {
        "ok": True,
        "tool": tool,
        "name": prof_name,
        "workspace_id": ws_s,
        "tab_id": tab_id,
        "pane_id": pane_id,
        "cwd": str(target_cwd),
        "command": cmd_str,
    }


def _device_job_path(job_id: str) -> Path:
    safe = re.sub(r"[^A-Za-z0-9_-]", "", job_id)
    if not safe:
        raise ValueError("Ungültige Job-ID")
    return _cache_dir() / f".ai_device_auth_{safe}.json"


def codex_device_start(name: str) -> dict[str, Any]:
    """Startet den offiziellen OpenAI Device-Auth-Flow für ein Codex-Profil."""
    if name != "default":
        validate_profile_name(name)
        create_profile("codex", name)
    code, payload, err = _http_json(
        f"{CODEX_AUTH_BASE_URL}/api/accounts/deviceauth/usercode",
        method="POST",
        headers={"User-Agent": "codex-cli/0.173.0", "Accept": "application/json"},
        json_body={"client_id": CODEX_OAUTH_CLIENT_ID},
        timeout=15.0,
    )
    if code != 200 or not payload or not payload.get("device_auth_id"):
        raise RuntimeError(f"OpenAI Device-Code fehlgeschlagen: {err or f'HTTP {code}'}")
    job_id = uuid.uuid4().hex[:16]
    user_code = str(payload.get("user_code") or payload.get("usercode") or "")
    job_data = {
        "job_id": job_id,
        "tool": "codex",
        "name": name,
        "device_auth_id": str(payload["device_auth_id"]),
        "user_code": user_code,
        "created_at": time.time(),
    }
    atomic_write_json(_device_job_path(job_id), job_data, mode=0o600)
    return {
        "ok": True,
        "job_id": job_id,
        "name": name,
        "user_code": user_code,
        "verification_url": f"{CODEX_AUTH_BASE_URL}/codex/device",
    }


def codex_device_poll(job_id: str) -> dict[str, Any]:
    """Prüft den Device-Auth-Job und schreibt bei Erfolg auth.json ins Codex-Profil."""
    jpath = _device_job_path(job_id)
    job = _load_json(jpath)
    if not job:
        raise FileNotFoundError("Device-Auth-Job nicht gefunden oder abgelaufen")

    code, code_payload, err = _http_json(
        f"{CODEX_AUTH_BASE_URL}/api/accounts/deviceauth/token",
        method="POST",
        headers={"User-Agent": "codex-cli/0.173.0", "Accept": "application/json"},
        json_body={"device_auth_id": job["device_auth_id"], "user_code": job["user_code"]},
        timeout=15.0,
    )
    if code in (403, 404):
        return {"ok": True, "status": "pending"}
    if code != 200 or not code_payload or "authorization_code" not in code_payload:
        return {"ok": False, "status": "error", "error": err or f"HTTP {code}"}

    tcode, tokens, terr = _http_json(
        f"{CODEX_AUTH_BASE_URL}/oauth/token",
        method="POST",
        headers={"User-Agent": "codex-cli/0.173.0", "Accept": "application/json"},
        form_body={
            "grant_type": "authorization_code",
            "code": str(code_payload["authorization_code"]),
            "redirect_uri": f"{CODEX_AUTH_BASE_URL}/deviceauth/callback",
            "client_id": CODEX_OAUTH_CLIENT_ID,
            "code_verifier": str(code_payload["code_verifier"]),
        },
        timeout=15.0,
    )
    if tcode != 200 or not tokens or not tokens.get("access_token"):
        return {"ok": False, "status": "error", "error": terr or f"Token-Exchange HTTP {tcode}"}

    name = str(job["name"])
    real_home = _real_home()
    profiles_root = Path(os.environ.get("CODEX_PROFILE_DIR", str(real_home / ".codex-profiles")))
    pdir = (real_home / ".codex") if name == "default" else codex_profile.prepare_profile(name, real_home, profiles_root)
    parsed = _extract_codex_auth({"tokens": tokens})
    auth_doc = {
        "auth_mode": "chatgpt",
        "OPENAI_API_KEY": None,
        "tokens": {
            "id_token": tokens.get("id_token"),
            "access_token": tokens.get("access_token"),
            "refresh_token": tokens.get("refresh_token"),
            "account_id": parsed.get("account_id") or None,
        },
        "last_refresh": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
    }
    atomic_write_json(pdir / "auth.json", auth_doc, mode=0o600)
    try:
        jpath.unlink(missing_ok=True)
    except OSError:
        pass
    return {"ok": True, "status": "completed", "name": name, "email": parsed.get("email", ""), "plan": parsed.get("plan", "")}


def import_credentials(tool: str, name: str, raw_secret: str) -> dict[str, Any]:
    """Speichert eingefügte Zugangsdaten (JSON oder Token/API-Key) isoliert im Profil."""
    if tool not in TOOLS:
        raise ValueError(f"Unbekanntes Tool: {tool}")
    if name != "default":
        validate_profile_name(name)
    text = raw_secret.strip()
    if not text:
        raise ValueError("Leere Zugangsdaten")

    real_home = _real_home()
    if tool == "codex":
        profiles_root = Path(os.environ.get("CODEX_PROFILE_DIR", str(real_home / ".codex-profiles")))
        pdir = (real_home / ".codex") if name == "default" else codex_profile.prepare_profile(name, real_home, profiles_root)
        if text.startswith("{"):
            data = json.loads(text)
            if not isinstance(data, dict) or (not data.get("tokens") and not data.get("OPENAI_API_KEY") and not data.get("access_token")):
                raise ValueError("Ungültiges auth.json-Format")
            if "access_token" in data and "tokens" not in data:
                data = {"auth_mode": "chatgpt", "OPENAI_API_KEY": None, "tokens": data}
            atomic_write_json(pdir / "auth.json", data, mode=0o600)
        elif text.startswith("sk-"):
            atomic_write_json(pdir / "auth.json", {"auth_mode": "apikey", "OPENAI_API_KEY": text}, mode=0o600)
        else:
            raise ValueError("Codex erwartet auth.json oder einen sk-... API-Key")
        return {"ok": True, "tool": tool, "name": name}

    if tool == "claude":
        profiles_root = Path(os.environ.get("CLAUDE_PROFILE_DIR", str(real_home / ".claude-profiles")))
        pdir = (real_home / ".claude") if name == "default" else claude_profile.prepare_profile(name, real_home, profiles_root)
        if text.startswith("{"):
            data = json.loads(text)
            if not isinstance(data, dict) or (not data.get("claudeAiOauth") and not data.get("accessToken")):
                raise ValueError("Ungültiges .credentials.json-Format")
            if "accessToken" in data and "claudeAiOauth" not in data:
                data = {"claudeAiOauth": data}
            atomic_write_json(pdir / ".credentials.json", data, mode=0o600)
        else:
            atomic_write_json(
                pdir / ".credentials.json",
                {"claudeAiOauth": {"accessToken": text}},
                mode=0o600,
            )
        return {"ok": True, "tool": tool, "name": name}

    # Antigravity
    profiles_root = Path(os.environ.get("AGY_PROFILE_DIR", str(real_home / ".agy-profiles")))
    pdir = (real_home / ".gemini" / "antigravity-cli") if name == "default" else (profiles_root / name / ".gemini" / "antigravity-cli")
    if name != "default" and not (profiles_root / name).is_dir():
        create_profile("agy", name)
    data = json.loads(text)
    if not isinstance(data, dict) or not data.get("token"):
        raise ValueError("Antigravity erwartet Token-JSON mit Feld 'token'")
    atomic_write_json(pdir / "antigravity-oauth-token", data, mode=0o600)
    return {"ok": True, "tool": tool, "name": name}


def render_text_report(data: dict[str, Any]) -> str:
    """Formatiert eine kompakte CLI-Übersicht über alle Tools und Profile."""
    lines: list[str] = []
    labels = {"agy": "Antigravity (agy)", "claude": "Claude Code", "codex": "Codex CLI"}
    for tool in TOOLS:
        accs = data["tools"].get(tool) or []
        enabled_accs = [a for a in accs if a["enabled"]]
        disabled_cnt = len(accs) - len(enabled_accs)
        suffix = f", {disabled_cnt} deaktiviert" if disabled_cnt else ""
        lines.append(f"=== {labels[tool]} ({len(enabled_accs)} aktiv{suffix}) ===")
        if not enabled_accs:
            lines.append("  (keine aktiven Konten)")
            continue
        for a in enabled_accs:
            if a["status"] not in ("ok", "stale"):
                lines.append(f"  {a['name']:14s}  ⚪ {a['status_label']}  {a.get('email','')}")
                continue
            pool_bits = []
            for pkey, pval in (a.get("pools") or {}).items():
                w5 = (pval or {}).get("5h")
                ww = (pval or {}).get("weekly")
                s5 = f"5h:{w5['used_percent']:.0f}%({w5['reset_label']})" if w5 else ""
                s7 = f"7d:{ww['used_percent']:.0f}%" if ww else ""
                tag = f"{pkey} " if len(a.get("pools") or {}) > 1 else ""
                pool_bits.append(f"{tag}{s5} {s7}".strip())
            mark = " ◀ AKTIV" if a.get("active") else ""
            lines.append(f"  {a['name']:14s}  {' | '.join(pool_bits)}{mark}")
        rec = (data.get("recommendations") or {}).get(tool)
        if rec:
            lines.append(f"  → Empfehlung: {rec['start_cmd']} (5h:{rec['used_5h']:.0f}% · 7d:{rec['used_7d']:.0f}%)")
    sessions = data.get("sessions") or []
    if sessions:
        lines.append(f"=== Laufende Sessions ({len(sessions)}) ===")
        for s in sessions:
            where = s.get("cwd") or "-"
            pane = s.get("pane_id") or s.get("tmux_pane") or f"pid:{s.get('pid')}"
            lines.append(f"  {s.get('tool','?'):6s} @{s.get('account','default'):10s} [{s.get('status','?')}] {pane}  {where}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    """CLI-Einstiegspunkt für ai-usage."""
    ap = argparse.ArgumentParser(prog="ai-usage", description=__doc__.splitlines()[0])
    sub = ap.add_subparsers(dest="cmd")

    p_st = sub.add_parser("status", help="Usage aller Profile abrufen")
    p_st.add_argument("--tool", choices=TOOLS, default="")
    p_st.add_argument("--force", action="store_true")
    p_st.add_argument("--json", action="store_true", dest="as_json")

    p_pc = sub.add_parser("profile-create", help="Neues Profil anlegen")
    p_pc.add_argument("--tool", choices=TOOLS, required=True)
    p_pc.add_argument("--name", required=True)
    p_pc.add_argument("--json", default="", dest="patch_json")

    p_pu = sub.add_parser("profile-update", help="Profil-Einstellungen ändern")
    p_pu.add_argument("--tool", choices=TOOLS, required=True)
    p_pu.add_argument("--name", required=True)
    p_pu.add_argument("--json", required=True, dest="patch_json")

    sub.add_parser("config-get", help="Globale Addon-Konfiguration ausgeben")
    p_cs = sub.add_parser("config-set", help="Globale Addon-Konfiguration speichern")
    p_cs.add_argument("--json", required=True, dest="patch_json")

    p_ds = sub.add_parser("codex-device-start", help="OpenAI Device-Auth starten")
    p_ds.add_argument("--name", required=True)

    p_dp = sub.add_parser("codex-device-poll", help="OpenAI Device-Auth abschließen")
    p_dp.add_argument("--job", required=True)

    p_im = sub.add_parser("auth-import", help="Zugangsdaten über stdin ins Profil importieren")
    p_im.add_argument("--tool", choices=TOOLS, required=True)
    p_im.add_argument("--name", required=True)

    p_ss = sub.add_parser("session-start", help="Neuen Herdr-Tab für Profil starten")
    p_ss.add_argument("--tool", choices=TOOLS, required=True)
    p_ss.add_argument("--name", required=True)
    p_ss.add_argument("--cwd", default="")
    p_ss.add_argument("--model", default="")
    p_ss.add_argument("--effort", default="")
    p_ss.add_argument("--workspace", default="")
    p_ss.add_argument("--dry-run", action="store_true")

    args = ap.parse_args(argv)
    try:
        cmd = args.cmd or "status"
        if cmd == "status":
            tool = getattr(args, "tool", "")
            force = getattr(args, "force", False)
            as_json = getattr(args, "as_json", False)
            data = fetch_status(tool_filter=tool, force=force)
            if as_json:
                print(json.dumps(data, ensure_ascii=False))
            else:
                print(render_text_report(data))
            return 0
        if cmd == "profile-create":
            patch = json.loads(args.patch_json) if args.patch_json else None
            print(json.dumps(create_profile(args.tool, args.name, patch), ensure_ascii=False))
            return 0
        if cmd == "profile-update":
            patch = json.loads(args.patch_json)
            cfg = update_profile_config(args.tool, args.name, patch)
            print(json.dumps({"ok": True, "profile": cfg["profiles"][args.tool].get(args.name)}, ensure_ascii=False))
            return 0
        if cmd == "config-get":
            print(json.dumps(load_config(), ensure_ascii=False))
            return 0
        if cmd == "config-set":
            patch = json.loads(args.patch_json)
            print(json.dumps({"ok": True, "config": update_global_config(patch)}, ensure_ascii=False))
            return 0
        if cmd == "codex-device-start":
            print(json.dumps(codex_device_start(args.name), ensure_ascii=False))
            return 0
        if cmd == "codex-device-poll":
            print(json.dumps(codex_device_poll(args.job), ensure_ascii=False))
            return 0
        if cmd == "auth-import":
            raw = sys.stdin.read()
            print(json.dumps(import_credentials(args.tool, args.name, raw), ensure_ascii=False))
            return 0
        if cmd == "session-start":
            res = herdr_launch_session(
                args.tool,
                args.name,
                cwd=args.cwd,
                model=args.model,
                effort=args.effort,
                workspace_id=args.workspace,
                dry_run=args.dry_run,
            )
            print(json.dumps(res, ensure_ascii=False))
            return 0
        return 2
    except (ValueError, RuntimeError, FileNotFoundError, json.JSONDecodeError) as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
