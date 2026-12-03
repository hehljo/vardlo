#!/usr/bin/env python3
"""PTY-Brücke für Claude Code OAuth-Login (`claude auth login --claudeai`) über das Web-UI."""

from __future__ import annotations

import argparse
import json
import os
import pty
import re
import select
import subprocess
import sys
import time
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import claude_profile  # noqa: E402
from profile_common import validate_profile_name  # noqa: E402

_ANSI_RE = re.compile(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]")
_URL_RE = re.compile(r"https://claude\.ai/oauth/authorize\S+")


def strip_ansi(text: str) -> str:
    """Entfernt ANSI- und OSC-Terminal-Sequenzen aus PTY-Ausgaben."""
    return _ANSI_RE.sub("", text)


def _emit(obj: dict[str, object]) -> None:
    print(json.dumps(obj, ensure_ascii=False), flush=True)


def run_oauth_bridge(name: str, timeout_sec: int = 600) -> int:
    """Startet `claude auth login --claudeai`, meldet die OAuth-URL und wartet auf den Code per stdin."""
    real_home, profiles_root, claude_bin = claude_profile.get_paths()
    if name == "default":
        config_dir = real_home / ".claude"
        env = dict(os.environ)
        env["HOME"] = str(real_home)
        env["CLAUDE_CONFIG_DIR"] = str(config_dir)
        env.pop("DBUS_SESSION_BUS_ADDRESS", None)
    else:
        validate_profile_name(name)
        config_dir = claude_profile.prepare_profile(name, real_home, profiles_root)
        env = claude_profile.build_child_env(name, config_dir, real_home)

    env["BROWSER"] = "/bin/true"
    env["TERM"] = "xterm-256color"

    master, slave = pty.openpty()
    proc = subprocess.Popen(
        [str(claude_bin), "auth", "login", "--claudeai"],
        stdin=slave,
        stdout=slave,
        stderr=slave,
        env=env,
        close_fds=True,
    )
    os.close(slave)

    raw_buf = ""
    auth_url = ""
    try:
        deadline_url = time.monotonic() + 20.0
        while time.monotonic() < deadline_url:
            r, _, _ = select.select([master], [], [], 0.2)
            if master in r:
                try:
                    chunk = os.read(master, 4096).decode("utf-8", errors="replace")
                except OSError:
                    break
                raw_buf += chunk
                clean = strip_ansi(raw_buf)
                m = _URL_RE.search(clean)
                if m and ("Paste code" in clean or "code" in clean.lower()):
                    auth_url = m.group(0)
                    break
            if proc.poll() is not None:
                break

        if not auth_url:
            clean = strip_ansi(raw_buf).strip()
            _emit({"ok": False, "error": f"Keine Claude OAuth-URL erhalten: {clean[-200:]}"})
            return 1

        _emit({"ok": True, "auth_url": auth_url})

        # Auf Code-Zeile über stdin warten
        r_in, _, _ = select.select([sys.stdin], [], [], timeout_sec)
        if sys.stdin not in r_in:
            _emit({"ok": False, "error": "Zeitüberschreitung beim Warten auf den Bestätigungscode"})
            return 1
        line = sys.stdin.readline()
        if not line:
            _emit({"ok": False, "error": "Abbruch vor Code-Eingabe"})
            return 1
        try:
            payload = json.loads(line)
            code = str(payload.get("code") or "").strip()
        except json.JSONDecodeError:
            code = line.strip()
        if not code:
            _emit({"ok": False, "error": "Leerer Bestätigungscode"})
            return 1

        os.write(master, (code + "\r").encode("utf-8"))

        out_after = ""
        deadline_end = time.monotonic() + 25.0
        while time.monotonic() < deadline_end:
            r, _, _ = select.select([master], [], [], 0.25)
            if master in r:
                try:
                    out_after += os.read(master, 4096).decode("utf-8", errors="replace")
                except OSError:
                    break
            if proc.poll() is not None:
                break

        rc = proc.poll()
        cred = config_dir / ".credentials.json"
        if rc == 0 and cred.is_file() and cred.stat().st_size > 0:
            _emit({"ok": True, "status": "completed", "name": name})
            return 0

        clean_tail = strip_ansi(out_after).strip()[-200:]
        _emit({"ok": False, "error": clean_tail or f"Claude Login fehlgeschlagen (Exit {rc})"})
        return 1
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
        try:
            os.close(master)
        except OSError:
            pass


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--name", required=True)
    args = ap.parse_args()
    return run_oauth_bridge(args.name)


if __name__ == "__main__":
    raise SystemExit(main())
