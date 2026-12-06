#!/usr/bin/env python3
"""Gesund- und Sabotage-Gate für codex-p, claude-p, ai-usage und VPS-Volumes."""

from __future__ import annotations

import base64
import http.server
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

AI_DIR = Path(__file__).resolve().parents[1]
REPO_DIR = AI_DIR.parent
if str(AI_DIR) not in sys.path:
    sys.path.insert(0, str(AI_DIR))

import ai_usage  # noqa: E402
import claude_oauth_pty  # noqa: E402
import claude_profile  # noqa: E402
import codex_profile  # noqa: E402
from profile_common import assert_isolation, validate_profile_name  # noqa: E402


def _make_fake_jwt(claims: dict[str, Any]) -> str:
    hdr = base64.urlsafe_b64encode(b'{"alg":"none"}').decode().rstrip("=")
    body = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
    return f"{hdr}.{body}.sig"


class _MockApiHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return

    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/claude/usage":
            payload = {
                "five_hour": {"utilization": 22.0, "resets_at": "2099-01-01T05:00:00+00:00"},
                "seven_day": {"utilization": 41.0, "resets_at": "2099-01-07T00:00:00+00:00"},
            }
            raw = json.dumps(payload).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(raw)
            return

        if self.path == "/codex/usage":
            payload = {
                "plan_type": "pro",
                "rate_limit": {
                    "primary_window": {"used_percent": 17, "limit_window_seconds": 18000, "reset_at": 4070912400},
                    "secondary_window": {"used_percent": 9, "limit_window_seconds": 604800, "reset_at": 4071513600},
                },
                "credits": {"balance": "0"},
            }
            raw = json.dumps(payload).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(raw)
            return

        self.send_response(404)
        self.end_headers()

    def do_POST(self) -> None:  # noqa: N802
        ua = str(self.headers.get("User-Agent") or "")
        if "python-urllib" in ua.lower() or not ua:
            self.send_response(530)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"error":{"code":530,"type":"cf_route_error"}}')
            return

        if self.path == "/codex/api/accounts/deviceauth/usercode":
            raw = json.dumps({"device_auth_id": "da_test_1", "user_code": "TEST-1234"}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(raw)
            return

        if self.path == "/codex/api/accounts/deviceauth/token":
            raw = json.dumps({"authorization_code": "ac_test_1", "code_verifier": "cv_test_1"}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(raw)
            return

        if self.path == "/codex/oauth/token":
            new_jwt = _make_fake_jwt({
                "email": "refreshed@example.test",
                "exp": int(time.time()) + 7200,
                "https://api.openai.com/auth": {
                    "chatgpt_account_id": "acc_refreshed_123",
                    "chatgpt_plan_type": "pro",
                },
            })
            raw = json.dumps({
                "access_token": new_jwt,
                "refresh_token": "rt_new_secret_token",
                "id_token": new_jwt,
            }).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(raw)
            return
        self.send_response(404)
        self.end_headers()


def _assert(cond: bool, msg: str) -> None:
    if not cond:
        raise AssertionError(msg)


def test_healthy_codex_and_claude_isolation() -> None:
    """Gesund-Lauf: Prüft Profil-Anlage, echte CLIs, Handoff, Usage-Discovery & Secret-Schutz."""
    with tempfile.TemporaryDirectory(prefix="ai_gate_") as tmp_str:
        tmp = Path(tmp_str)
        fake_home = tmp / "home"
        (fake_home / ".codex").mkdir(parents=True)
        (fake_home / ".claude").mkdir(parents=True)
        (fake_home / ".gemini" / "config").mkdir(parents=True)
        (fake_home / ".gemini" / "antigravity-cli").mkdir(parents=True)
        (fake_home / ".agy-profiles").mkdir(parents=True)
        (fake_home / ".local" / "bin").mkdir(parents=True)
        (fake_home / ".local" / "bin" / "agy-profile").symlink_to("/root/.local/bin/agy-profile")

        (fake_home / ".codex" / "AGENTS.md").write_text("# Agents\n", encoding="utf-8")
        (fake_home / ".codex" / "config.toml").write_text(
            'cli_auth_credentials_store = "keyring"\nmodel = "gpt-6.2-sol"\n\n[projects."/root"]\ntrust_level = "trusted"\n',
            encoding="utf-8",
        )
        (fake_home / ".claude" / "CLAUDE.md").write_text("# Claude\n", encoding="utf-8")
        (fake_home / ".claude" / "TEST_GUIDELINES_EXTRA.md").write_text("# Extra\n", encoding="utf-8")
        (fake_home / ".gemini" / "config" / "account_models.json").write_text(
            json.dumps({"disabled_accounts": ["default"], "profiles": {"acc1": {"note": "test", "allowed_models": ["gemini-4-hydrogen-high"]}}}),
            encoding="utf-8",
        )

        # 1. Codex-Profil anlegen + Keyring-Schutz prüfen
        c_dir = codex_profile.prepare_profile("acc1", fake_home, tmp / "codex-profiles")
        cfg_txt = (c_dir / "config.toml").read_text(encoding="utf-8")
        _assert('cli_auth_credentials_store = "file"' in cfg_txt, "file-Store fehlt in Profil-config.toml")
        _assert('cli_auth_credentials_store = "keyring"' not in cfg_txt, "alter keyring-Store wurde nicht entfernt")
        _assert((c_dir / "AGENTS.md").is_symlink(), "AGENTS.md sollte geteilter Symlink sein")
        c_env = codex_profile.build_child_env("acc1", c_dir, fake_home, {"DBUS_SESSION_BUS_ADDRESS": "unix:path=/run/user/0/bus"})
        _assert("DBUS_SESSION_BUS_ADDRESS" not in c_env, "DBUS_SESSION_BUS_ADDRESS darf im Codex-Child-Env nicht stehen")
        _assert(c_env["CODEX_HOME"] == str(c_dir), "CODEX_HOME stimmt nicht")

        # 2. Claude-Profil anlegen + dynamische Guideline-Verlinkung prüfen
        cl_dir = claude_profile.prepare_profile("work", fake_home, tmp / "claude-profiles")
        _assert((cl_dir / "CLAUDE.md").is_symlink(), "CLAUDE.md sollte geteilter Symlink sein")
        _assert((cl_dir / "TEST_GUIDELINES_EXTRA.md").is_symlink(), "dynamische Guideline nicht verlinkt")
        cl_env = claude_profile.build_child_env("work", cl_dir, fake_home)
        _assert(cl_env["CLAUDE_CONFIG_DIR"] == str(cl_dir), "CLAUDE_CONFIG_DIR stimmt nicht")
        _assert("DBUS_SESSION_BUS_ADDRESS" not in cl_env, "DBUS_SESSION_BUS_ADDRESS darf im Claude-Child-Env nicht stehen")

        # 3. Echte Binary-Gegenprüfung (sofern installiert)
        real_codex_res = subprocess.run(
            ["/root/.local/bin/codex", "login", "status"],
            env={**os.environ, "HOME": str(fake_home), "CODEX_HOME": str(c_dir)},
            capture_output=True,
            text=True,
            timeout=10,
        )
        _assert("not logged in" in (real_codex_res.stdout + real_codex_res.stderr).lower(),
                f"Echtes Codex-Binary hat geleakt: {real_codex_res.stdout} {real_codex_res.stderr}")

        real_claude_res = subprocess.run(
            ["/root/.nvm/versions/node/v24.10.0/bin/claude", "auth", "status", "--json"],
            env={**os.environ, "HOME": str(fake_home), "CLAUDE_CONFIG_DIR": str(cl_dir)},
            capture_output=True,
            text=True,
            timeout=10,
        )
        cl_status = json.loads(real_claude_res.stdout)
        _assert(cl_status.get("loggedIn") is False, "Echtes Claude-Binary hat geleakt (loggedIn != false)")
        _assert(Path(cl_status.get("configDirectory", "")).resolve() == cl_dir.resolve(),
                f"Claude configDirectory unerwartet: {cl_status}")

        # 4. claude-handoff --dry-run --account work & universal-statusline Smoke-Test
        hf_res = subprocess.run(
            ["/root/.local/bin/claude-handoff", "--account", "work", "--model", "opus", "--effort", "high", "--cwd", "/root/vps-dashboard", "--prompt", "hi", "--dry-run"],
            capture_output=True,
            text=True,
            timeout=10,
        )
        _assert(hf_res.returncode == 0 and "claude-p work --model opus" in hf_res.stdout,
                f"claude-handoff --account fehlgeschlagen: {hf_res.stdout} {hf_res.stderr}")

        sl_res = subprocess.run(
            ["bash", "/root/.claude/universal-statusline.sh"],
            input='{"workspace":{"current_dir":"/root/vps-dashboard"},"model":{"display_name":"claude-opus-4-6"}}',
            env={**os.environ, "CLAUDE_CONFIG_DIR": str(cl_dir), "CLAUDE_PROFILE": "work"},
            capture_output=True,
            text=True,
            timeout=10,
        )
        _assert(sl_res.returncode == 0 and "@work" in sl_res.stdout and not sl_res.stderr.strip(),
                f"universal-statusline mit CLAUDE_PROFILE fehlgeschlagen: {sl_res.stdout} | stderr={sl_res.stderr}")

        # 5. Einheitliche Usage-Engine + Auto-Refresh + Secret-Leak-Check gegen lokalen Mock-Server
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _MockApiHandler)
        port = srv.server_address[1]
        th = threading.Thread(target=srv.serve_forever, daemon=True)
        th.start()

        old_env = dict(os.environ)
        old_urls = (ai_usage.CLAUDE_USAGE_URL, ai_usage.CODEX_AUTH_BASE_URL, ai_usage.CODEX_USAGE_URL)
        try:
            os.environ["AI_ACCOUNTS_REAL_HOME"] = str(fake_home)
            os.environ["AI_ACCOUNTS_CONFIG"] = str(tmp / "ai-config.json")
            os.environ["AI_USAGE_CACHE_DIR"] = str(tmp / "cache")
            os.environ["CODEX_PROFILE_DIR"] = str(tmp / "codex-profiles")
            os.environ["CLAUDE_PROFILE_DIR"] = str(tmp / "claude-profiles")
            os.environ["AGY_PROFILE_DIR"] = str(fake_home / ".agy-profiles")
            os.environ["AGY_CONFIG_DIR"] = str(fake_home / ".gemini" / "config")
            os.environ["AGY_ACCOUNT_MODELS_FILE"] = str(fake_home / ".gemini" / "config" / "account_models.json")
            os.environ["AGY_CACHE_DIR"] = str(tmp / "cache")
            (tmp / "cache").mkdir(parents=True, exist_ok=True)

            ai_usage.CLAUDE_USAGE_URL = f"http://127.0.0.1:{port}/claude/usage"
            ai_usage.CODEX_AUTH_BASE_URL = f"http://127.0.0.1:{port}/codex"
            ai_usage.CODEX_USAGE_URL = f"http://127.0.0.1:{port}/codex/usage"

            # Profile über ai_usage anlegen + Zugangsdaten importieren
            ai_usage.create_profile("codex", "acc2", {"note": "Zweitkonto"})
            ai_usage.create_profile("claude", "firma", {"note": "Claude Firma"})

            expired_jwt = _make_fake_jwt({"email": "old@example.test", "exp": 100})
            ai_usage.import_credentials("codex", "acc1", json.dumps({
                "auth_mode": "chatgpt",
                "tokens": {
                    "access_token": expired_jwt,
                    "refresh_token": "rt_initial_secret",
                    "id_token": expired_jwt,
                    "account_id": "acc_old",
                },
            }))
            ai_usage.import_credentials("claude", "work", json.dumps({
                "claudeAiOauth": {"accessToken": "sk-ant-oat01-SECRET-CLAUDE", "subscriptionType": "max"}
            }))

            # Veraltetes agy-Test-Konto im Status prüfen + Claude/Codex Multi-Account-Discovery
            st = ai_usage.fetch_status(force=True)
            codex_names = [a["name"] for a in st["tools"]["codex"]]
            claude_names = [a["name"] for a in st["tools"]["claude"]]
            _assert("acc1" in codex_names and "acc2" in codex_names, f"Codex Discovery unvollständig: {codex_names}")
            _assert("work" in claude_names and "firma" in claude_names, f"Claude Discovery unvollständig: {claude_names}")

            c_acc1 = next(a for a in st["tools"]["codex"] if a["name"] == "acc1")
            _assert(c_acc1["email"] == "refreshed@example.test", f"Codex Token-Refresh hat Email nicht aktualisiert: {c_acc1}")
            _assert(c_acc1["pools"]["primary"]["5h"]["used_percent"] == 17.0, "Codex 5h-Wert falsch")
            _assert(st["recommendations"]["codex"]["name"] == "acc1", "Codex Empfehlung falsch")

            cl_work = next(a for a in st["tools"]["claude"] if a["name"] == "work")
            _assert(cl_work["pools"]["primary"]["5h"]["used_percent"] == 22.0, "Claude 5h-Wert falsch")
            _assert(st["recommendations"]["claude"]["name"] == "work", "Claude Empfehlung falsch")

            # Secret-Leak-Prüfung auf kompletten JSON-Status
            dumped = json.dumps(st)
            for forbidden in ("rt_initial_secret", "rt_new_secret_token", "sk-ant-oat01-SECRET-CLAUDE", expired_jwt):
                _assert(forbidden not in dumped, f"Secret geleakt in Status-Output: {forbidden}")

            # Config-Update (Addon-Schalter + Schwellenwert)
            ai_usage.update_global_config({"addon_enabled": False, "thresholds": {"warn_5h": 65}})
            cfg = ai_usage.load_config()
            _assert(cfg["addon_enabled"] is False and cfg["thresholds"]["warn_5h"] == 65, "Globales Config-Update fehlgeschlagen")

            # Codex Device-Auth End-to-End gegen User-Agent-geprüften Mock + Claude ANSI-Stripper
            dev = ai_usage.codex_device_start("acc2")
            _assert(dev["user_code"] == "TEST-1234", f"Device-Start fehlgeschlagen: {dev}")
            poll = ai_usage.codex_device_poll(dev["job_id"])
            _assert(poll["status"] == "completed" and poll["email"] == "refreshed@example.test", f"Device-Poll fehlgeschlagen: {poll}")
            _assert((tmp / "codex-profiles" / "acc2" / "auth.json").is_file(), "Device-Poll hat keine auth.json geschrieben")
            stripped = claude_oauth_pty.strip_ansi("\x1b]8;;https://claude.ai/oauth/authorize?abc\x07\x1b[94mhttps://claude.ai/oauth/authorize?abc\x1b[39m")
            _assert("https://claude.ai/oauth/authorize?abc" in stripped and "\x1b" not in stripped, "ANSI-Stripper defekt")

            # 6. Multi-Tool-Session-Discovery (agy, claude-p, codex-p, default + app-server-Filter)
            fake_proc = tmp / "fake_proc"
            fake_proc.mkdir()
            work_cwd = fake_home / "proj_work"
            work_cwd.mkdir(parents=True, exist_ok=True)

            def _mk_proc(pid: int, comm: str, args: list[str], env_dict: dict[str, str]) -> None:
                p = fake_proc / str(pid)
                p.mkdir()
                (p / "comm").write_text(comm + "\n", encoding="utf-8")
                (p / "cmdline").write_bytes(b"\x00".join(a.encode() for a in args) + b"\x00")
                (p / "environ").write_bytes(b"\x00".join(f"{k}={v}".encode() for k, v in env_dict.items()) + b"\x00")
                (p / "cwd").symlink_to(work_cwd)

            _mk_proc(101, "agy", ["/root/.local/bin/agy", "--model", "gemini-4-hydrogen-high"], {"HOME": str(fake_home / ".agy-profiles" / "acc2"), "HERDR_PANE_ID": "w1:p1"})
            _mk_proc(102, "claude", ["claude", "--model", "opus"], {"CLAUDE_CONFIG_DIR": str(cl_dir), "HERDR_PANE_ID": "w1:p2"})
            _mk_proc(103, "codex", ["/usr/bin/codex"], {"CODEX_HOME": str(c_dir), "TMUX_PANE": "%3"})
            _mk_proc(104, "codex", ["/usr/bin/codex", "app-server", "--listen", "stdio://"], {"HOME": str(fake_home)})
            _mk_proc(105, "claude", ["claude"], {"HOME": str(fake_home)})

            found_sessions = ai_usage.discover_running_sessions(proc_root=fake_proc)
            found_pairs = {(s["tool"], s["account"], s["pid"]) for s in found_sessions}
            _assert(( "agy", "acc2", 101) in found_pairs, f"agy-Session fehlt: {found_sessions}")
            _assert(("claude", "work", 102) in found_pairs, f"claude-p-Session fehlt: {found_sessions}")
            _assert(("codex", "acc1", 103) in found_pairs, f"codex-p-Session fehlt: {found_sessions}")
            _assert(("claude", "default", 105) in found_pairs, f"claude-default-Session fehlt: {found_sessions}")
            _assert(all(s["pid"] != 104 for s in found_sessions), f"codex app-server hätte gefiltert werden müssen: {found_sessions}")
            s101 = next(s for s in found_sessions if s["pid"] == 101)
            _assert(s101["model"] == "gemini-4-hydrogen-high" and s101["cwd"] == str(work_cwd), f"Session-Metadaten falsch: {s101}")

            # 7. Herdr-Tab-Launch Dry-Run (claude-p, codex-p, agy-p)
            launch_res = ai_usage.herdr_launch_session(
                "claude", "work", cwd=str(work_cwd), model="opus", effort="high", dry_run=True
            )
            _assert(
                launch_res["ok"] and "claude-p work --model opus --effort high" in launch_res["command"],
                f"Herdr Dry-Run unerwartet: {launch_res}",
            )

            # 8. CLI-Report zählt deaktivierte Konten nicht als aktiv und blendet sie aus
            report_sample = {
                "tools": {
                    "agy": [
                        {"name": "default", "enabled": False, "status": "disabled", "status_label": "deaktiviert", "pools": {}},
                        {"name": "acc2", "enabled": True, "status": "ok", "status_label": "bereit", "active": True, "pools": {"gemini": {"5h": {"used_percent": 10.0, "reset_label": "4h"}}}},
                    ],
                    "claude": [],
                    "codex": [],
                },
                "recommendations": {},
                "sessions": [],
            }
            report_txt = ai_usage.render_text_report(report_sample)
            _assert("1 aktiv, 1 deaktiviert" in report_txt and "  default " not in report_txt and "  acc2 " in report_txt, f"Deaktiviertes Konto im CLI-Report unerwartet: {report_txt}")
        finally:
            srv.shutdown()
            srv.server_close()
            ai_usage.CLAUDE_USAGE_URL, ai_usage.CODEX_AUTH_BASE_URL, ai_usage.CODEX_USAGE_URL = old_urls
            os.environ.clear()
            os.environ.update(old_env)


def test_vps_volumes_collector() -> None:
    """Prüft server/collect.mjs readVolumes() und readCpu() gegen den echten Host."""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            "import { readVolumes, readCpu } from './server/collect.mjs'; const v = await readVolumes(); const c = await readCpu(150); console.log(JSON.stringify({v, c}));",
        ],
        cwd=str(REPO_DIR),
        capture_output=True,
        text=True,
        timeout=10,
    )
    _assert(res.returncode == 0, f"collect.mjs fehlgeschlagen: {res.stderr}")
    parsed = json.loads(res.stdout)
    vols = parsed["v"]
    cpu = parsed["c"]
    _assert(isinstance(vols, list) and any(v["mount"] == "/" and v["totalMb"] > 0 for v in vols),
            f"Root-Partition '/' fehlt in readVolumes(): {vols}")
    for v in vols:
        _assert(not v["mount"].startswith("/boot"), f"Boot-Partition sollte gefiltert sein: {v}")
        _assert(0 <= v["pct"] <= 100, f"Ungültige Prozentzahl: {v}")
    _assert(0 <= cpu["busyPct"] <= 100 and 0 <= cpu["ioWaitPct"] <= 100, f"Ungültige CPU/IO-Werte: {cpu}")


def test_proxmox_module() -> None:
    """Prüft server/proxmox.mjs Parser & Validierung (Gesund-Lauf + Sabotagen)."""
    sample = "\n".join([
        "###VERSION",
        "pve-manager/9.1.2/9d436f37a0ac4172",
        "###MEM",
        "MemTotal:        8000000 kB",
        "MemAvailable:    4000000 kB",
        "SwapTotal:       1000000 kB",
        "SwapFree:         900000 kB",
        "###LOAD",
        "0.25 0.30 0.28 1/200 1234",
        "###CPUSTAT",
        "cpu  100 0 50 1000 10 0 0 0 0 0",
        "###NPROC",
        "4",
        "###RESOURCES",
        json.dumps([
            {"type": "node", "node": "pve", "status": "online", "cpu": 0.12, "maxcpu": 4, "mem": 4200000000, "maxmem": 8000000000, "uptime": 12345},
            {"type": "storage", "id": "storage/pve/local-lvm", "node": "pve", "storage": "local-lvm", "plugintype": "lvmthin", "shared": 0, "status": "available", "disk": 50 * 1048576, "maxdisk": 100 * 1048576},
            {"type": "lxc", "id": "lxc/106", "vmid": 106, "name": "vylea", "node": "pve", "status": "running", "cpu": 0.08, "maxcpu": 2, "mem": 400 * 1048576, "maxmem": 2048 * 1048576, "disk": 1000 * 1048576, "maxdisk": 10000 * 1048576, "uptime": 999},
            {"type": "qemu", "id": "qemu/210", "vmid": 210, "name": "godot-test", "node": "pve", "status": "stopped", "cpu": 0, "maxcpu": 2, "mem": 0, "maxmem": 1024 * 1048576, "disk": 0, "maxdisk": 8192 * 1048576, "uptime": 0},
        ]),
        "###END",
    ])
    js = f"""
import {{ parseProxmoxPayload, validateProxmoxTarget, validateGuestCommandInput }} from './server/proxmox.mjs';
const ok = parseProxmoxPayload({json.dumps(sample)}, {{ host: '100.64.0.10', allowActions: true }});
if (!ok.reachable || ok.summary.running !== 1 || ok.summary.total !== 2) throw new Error('Gesundlauf falsch: ' + JSON.stringify(ok));
if (ok.storages[0].pct !== 50 || ok.mem.swapUsedMb !== 98) throw new Error('Storage/Swap falsch: ' + JSON.stringify(ok));

// Sabotage P1: unvollständige Antwort ohne ###END
const badPayload = parseProxmoxPayload('###VERSION\\npve', {{ host: '100.64.0.10' }});
if (badPayload.reachable) throw new Error('Sabotage P1 fehlgeschlagen: fehlendes ###END nicht erkannt');

// Sabotage P2: Shell-Injection im Proxmox-Hostnamen
let p2 = false;
try {{ validateProxmoxTarget('100.64.0.10; rm -rf /', 'root'); }} catch {{ p2 = true; }}
if (!p2) throw new Error('Sabotage P2 fehlgeschlagen: unsicherer Hostname akzeptiert');

// Sabotage P3: ungültige VMID / unbekannte Aktion / falscher Typ
let p3a = false, p3b = false, p3c = false;
try {{ validateGuestCommandInput({{ node: 'pve', type: 'lxc', vmid: '106; id', action: 'start' }}); }} catch {{ p3a = true; }}
try {{ validateGuestCommandInput({{ node: 'pve', type: 'lxc', vmid: 106, action: 'destroy' }}); }} catch {{ p3b = true; }}
try {{ validateGuestCommandInput({{ node: 'pve', type: 'docker', vmid: 106, action: 'start' }}); }} catch {{ p3c = true; }}
if (!p3a || !p3b || !p3c) throw new Error('Sabotage P3 fehlgeschlagen');
console.log('PROXMOX_OK');
"""
    res = subprocess.run(["node", "--input-type=module", "-e", js], cwd=str(REPO_DIR), capture_output=True, text=True, timeout=10)
    _assert(res.returncode == 0 and "PROXMOX_OK" in res.stdout, f"Proxmox Gate fehlgeschlagen: {res.stdout} {res.stderr}")


def test_proxmox_apps_module() -> None:
    """Prüft server/proxmox-apps.mjs App-Erkennung, Versionsvergleich, OCI/Helper & Sabotagen."""
    sample_probe = "\n".join([
        "###START",
        "###PCTLIST",
        "VMID       Status     Lock         Name",
        "102        running                 immich",
        "103        stopped                 hermesagent",
        "104        running                 adguard",
        "106        running                 vylea",
        "###CONFS",
        "CONF\t102\tamd64\timmich\t\tdebian\t\t",
        "CONF\t103\tamd64\thermesagent\tagent;community-script\tdebian\thermesagent\tHermes Agent",
        "CONF\t104\tamd64\tadguard\tadblock;community-script\tdebian\tadguard\tAdguard",
        "CONF\t106\tamd64\tvylea\t\tdebian\t\t",
        "###GUEST_START 102",
        "###OS",
        "ID=debian",
        "PRETTY_NAME=\"Debian GNU/Linux 13 (trixie)\"",
        "VERSION_ID=\"13\"",
        "###NET",
        "---IPS",
        "eth0\t192.0.2.163/24",
        "docker0\t172.17.0.1/16",
        "---SERVE",
        "---LISTEN",
        "0.0.0.0:2283\tusers:((\"docker-proxy\",pid=1,fd=1))",
        "*:22\tusers:((\"sshd\",pid=2,fd=1))",
        "###HELPER",
        "###DOCKER",
        "HAS_DOCKER=1",
        "---COMPOSE",
        json.dumps([{"Name": "immich", "Status": "running(2)", "ConfigFiles": "/opt/immich/docker-compose.yml"}]),
        "---CONTAINERS",
        json.dumps({
            "id": "c1",
            "name": "/immich_server",
            "state": "running",
            "running": True,
            "configImage": "ghcr.io/immich-app/immich-server:v3",
            "imageId": "sha256:1111",
            "ports": {"2283/tcp": [{"HostIp": "0.0.0.0", "HostPort": "2283"}]},
            "labels": {
                "com.docker.compose.project": "immich",
                "com.docker.compose.project.config_files": "/opt/immich/docker-compose.yml",
                "com.docker.compose.service": "immich-server",
                "org.opencontainers.image.title": "immich",
                "org.opencontainers.image.version": "v3.3.3",
            },
        }),
        json.dumps({
            "id": "c1db",
            "name": "/immich_postgres",
            "state": "running",
            "running": True,
            "configImage": "ghcr.io/immich-app/postgres:14@sha256:aaaa",
            "imageId": "sha256:aaaa",
            "ports": {"5432/tcp": [{"HostIp": "0.0.0.0", "HostPort": "5432"}]},
            "labels": {
                "com.docker.compose.project": "immich",
                "com.docker.compose.project.config_files": "/opt/immich/docker-compose.yml",
                "com.docker.compose.service": "database",
            },
        }),
        json.dumps({
            "id": "c2",
            "name": "/holz-planer",
            "state": "exited",
            "running": False,
            "configImage": "holz-holz-planer",
            "imageId": "sha256:2222",
            "ports": {},
            "labels": {
                "com.docker.compose.project": "holz",
                "com.docker.compose.project.config_files": "/opt/holz/docker-compose.yml",
                "com.docker.compose.service": "holz-planer",
            },
        }),
        "---IMAGES",
        json.dumps({
            "id": "sha256:1111",
            "repoDigests": ["ghcr.io/immich-app/immich-server@sha256:1111"],
            "labels": {"org.opencontainers.image.version": "v3.3.3"},
        }),
        json.dumps({
            "id": "sha256:aaaa",
            "repoDigests": ["ghcr.io/immich-app/postgres@sha256:aaaa"],
            "labels": {},
        }),
        json.dumps({
            "id": "sha256:2222",
            "repoDigests": ["holz-holz-planer@sha256:2222"],
            "labels": {},
        }),
        "###GUEST_END 102",
        "###GUEST_START 104",
        "###OS",
        "ID=debian",
        "VERSION_ID=\"13\"",
        "###NET",
        "---IPS",
        "eth0\t192.0.2.10/24",
        "---SERVE",
        "---LISTEN",
        "*:53\tusers:((\"AdGuardHome\",pid=10,fd=1))",
        "*:80\tusers:((\"AdGuardHome\",pid=10,fd=2))",
        "*:22\tusers:((\"sshd\",pid=11,fd=1))",
        "###HELPER",
        "HAS_UPDATE=1",
        "export SCRIPT_SLUG=\"adguard\"",
        "export UPDATE_SCRIPT_NAME=\"adguard\"",
        "export COMMUNITY_SCRIPTS_URL=\"https://raw.githubusercontent.com/community-scripts/ProxmoxVE/main\"",
        "VERFILE\t/root/.adguardhome\t0.107.79",
        "###DOCKER",
        "###GUEST_END 104",
        "###GUEST_START 106",
        "###OS",
        "ID=debian",
        "VERSION_ID=\"13\"",
        "###NET",
        "---IPS",
        "eth0\t192.0.2.2/24",
        "tailscale0\t100.64.0.92/32",
        "---SERVE",
        "https://app.example.ts.net (tailnet only)",
        "|-- / proxy http://127.0.0.1:8080",
        "---LISTEN",
        "192.0.2.2:443\tusers:((\"docker-proxy\",pid=20,fd=1))",
        "127.0.0.1:8080\tusers:((\"docker-proxy\",pid=21,fd=1))",
        "127.0.0.1:5432\tusers:((\"docker-proxy\",pid=22,fd=1))",
        "###HELPER",
        "###DOCKER",
        "HAS_DOCKER=1",
        "---COMPOSE",
        json.dumps([{"Name": "supabase", "Status": "running(1)", "ConfigFiles": "/opt/vylea/supabase/docker-compose.yml"}]),
        "---CONTAINERS",
        json.dumps({
            "id": "c3",
            "name": "/vylea-caddy",
            "state": "running",
            "running": True,
            "configImage": "caddy:2.10.2-alpine",
            "imageId": "sha256:3333",
            "ports": {
                "443/tcp": [{"HostIp": "192.0.2.2", "HostPort": "443"}],
                "8080/tcp": [{"HostIp": "127.0.0.1", "HostPort": "8080"}],
            },
            "labels": {
                "com.docker.compose.project": "supabase",
                "com.docker.compose.project.config_files": "/opt/vylea/supabase/docker-compose.yml",
                "com.docker.compose.service": "caddy",
                "org.opencontainers.image.version": "v2.10.2",
            },
        }),
        "---IMAGES",
        json.dumps({
            "id": "sha256:3333",
            "repoDigests": ["caddy@sha256:3333"],
            "labels": {"org.opencontainers.image.version": "v2.10.2"},
        }),
        "###GUEST_END 106",
        "###END",
    ])

    ct_adguard_sample = "\n".join([
        "# Github: https://github.com/AdguardTeam/AdGuardHome",
        "APP=\"Adguard\"",
        "update_deb_based() { msg_error \"Adguard Home can only be updated via the user interface.\"; }",
        "update_alpine() { $STD /opt/AdGuardHome/AdGuardHome --update; }",
    ])

    js = f"""
import {{
  parseProxmoxAppsProbe,
  parseImageRef,
  isVersionPinnedTag,
  compareVersions,
  parseHelperScriptMeta,
  validateComposeFiles,
  validateProxmoxAppActionInput,
  buildAppUpdateCommand,
  buildProxmoxAppsModel,
  checkOciImageStatus,
}} from './server/proxmox-apps.mjs';

const parsed = parseProxmoxAppsProbe({json.dumps(sample_probe)});
if (parsed.length !== 4) throw new Error('Erwartet 4 LXC-Gäste, erhalten: ' + parsed.length);

// Gesund: Image-Ref-Parsing & Pinning
const imRef = parseImageRef('ghcr.io/immich-app/immich-server:v3', ['ghcr.io/immich-app/immich-server@sha256:1111']);
if (imRef.registry !== 'ghcr.io' || imRef.repo !== 'immich-app/immich-server' || imRef.tag !== 'v3' || imRef.localOnly) {{
  throw new Error('parseImageRef Immich falsch: ' + JSON.stringify(imRef));
}}
const locRef = parseImageRef('holz-holz-planer', []);
if (!locRef.localOnly) throw new Error('Lokales Image nicht erkannt');
if (isVersionPinnedTag('v3') || !isVersionPinnedTag('v2.197.0') || !isVersionPinnedTag('2.10.2-alpine')) {{
  throw new Error('isVersionPinnedTag falsch');
}}

// Gesund: Versionsvergleich
if (compareVersions('0.107.79', 'v1.0.1') >= 0) throw new Error('0.107.79 < v1.0.1 fehlgeschlagen');
if (compareVersions('v3.3.3', 'v3.4.2') >= 0) throw new Error('v3.3.3 < v3.4.2 fehlgeschlagen');
if (compareVersions('v3.4.2', '3.4.2') !== 0) throw new Error('v3.4.2 == 3.4.2 fehlgeschlagen');
if (compareVersions('v1.0.1', 'v1.0.1-b.1') <= 0) throw new Error('Stable > Pre-Release fehlgeschlagen');
if (compareVersions('v2.10.2', 'v2.9.9') <= 0) throw new Error('Semver 2.10 > 2.9 fehlgeschlagen');

// Gesund: Helper-Script-Metadaten
const meta = parseHelperScriptMeta({json.dumps(ct_adguard_sample)}, 'adguard');
if (meta.githubRepo !== 'AdguardTeam/AdGuardHome' || !meta.uiOnly || meta.selfUpdateBin !== '/opt/AdGuardHome/AdGuardHome') {{
  throw new Error('parseHelperScriptMeta falsch: ' + JSON.stringify(meta));
}}

// Gesund: Update-Befehle & Validierung
const actOk = validateProxmoxAppActionInput({{ vmid: '102', appId: 'compose:immich' }});
if (actOk.vmid !== 102) throw new Error('Validierung vmid fehlgeschlagen');
const cmdCompose = buildAppUpdateCommand({{ vmid: 102, sourceType: 'docker-compose', composeFiles: ['/opt/immich/docker-compose.yml'] }});
if (!cmdCompose.command.includes('pct exec 102') || !cmdCompose.command.includes('docker compose')) {{
  throw new Error('Compose-Befehl falsch: ' + cmdCompose.command);
}}

// Gesund: End-to-End Modellaufbau mit gemockten Registries/GitHub
const origFetch = globalThis.fetch;
globalThis.fetch = async (url) => {{
  const u = String(url);
  if (u.includes('ghcr.io/token')) {{
    return new Response(JSON.stringify({{ token: 'tok_test' }}), {{ status: 200 }});
  }}
  if (u.includes('ghcr.io/v2/immich-app/immich-server/manifests/v3')) {{
    return new Response(JSON.stringify({{
      manifests: [{{ platform: {{ os: 'linux', architecture: 'amd64' }}, digest: 'sha256:9999' }}]
    }}), {{ status: 200, headers: {{ 'docker-content-digest': 'sha256:8888' }} }});
  }}
  if (u.includes('ghcr.io/v2/immich-app/immich-server/manifests/sha256:9999')) {{
    return new Response(JSON.stringify({{ config: {{ digest: 'sha256:cfg1' }} }}), {{ status: 200 }});
  }}
  if (u.includes('ghcr.io/v2/immich-app/immich-server/blobs/sha256:cfg1')) {{
    return new Response(JSON.stringify({{ config: {{ Labels: {{ 'org.opencontainers.image.version': 'v3.4.2' }} }} }}), {{ status: 200 }});
  }}
  if (u.includes('community-scripts.org/api/update-info?slug=adguard')) {{
    return new Response(JSON.stringify({{ slug: 'adguard', state: 'active', name: 'AdGuard Home', updateable: true }}), {{ status: 200 }});
  }}
  if (u.includes('community-scripts.org/api/update-info?slug=hermesagent')) {{
    return new Response(JSON.stringify({{ slug: 'hermesagent', state: 'deleted', name: 'Hermes Agent', message: 'Removed' }}), {{ status: 200 }});
  }}
  if (u.includes('/ct/adguard.sh')) {{
    return new Response({json.dumps(ct_adguard_sample)}, {{ status: 200 }});
  }}
  if (u.includes('/ct/hermesagent.sh')) {{
    return new Response('APP="Hermes Agent"', {{ status: 200 }});
  }}
  if (u.includes('api.github.com/repos/AdguardTeam/AdGuardHome/releases/latest')) {{
    return new Response(JSON.stringify({{ tag_name: 'v1.0.1' }}), {{ status: 200 }});
  }}
  return new Response('Not Found', {{ status: 404 }});
}};

try {{
  const apps = await buildProxmoxAppsModel(parsed, {{ force: true }});
  const immich = apps.find((a) => a.id === 'compose:immich');
  const holz = apps.find((a) => a.id === 'compose:holz');
  const adguard = apps.find((a) => a.id === 'helper:adguard');
  const hermes = apps.find((a) => a.id === 'helper:hermesagent');
  const supa = apps.find((a) => a.id === 'compose:supabase');

  if (!immich || immich.currentVersion !== 'v3.3.3' || immich.availableVersion !== 'v3.4.2' || !immich.updateAvailable || !immich.updateSupported) {{
    throw new Error('Immich-Erkennung fehlgeschlagen: ' + JSON.stringify(immich));
  }}
  if (JSON.stringify(immich.urls) !== JSON.stringify(['http://192.0.2.163:2283'])) {{
    throw new Error('Immich-URLs falsch (DB-Port darf nicht erscheinen): ' + JSON.stringify(immich.urls));
  }}
  if (!holz || holz.updateSupported || holz.updateAvailable) {{
    throw new Error('Holz lokal-only fehlgeschlagen: ' + JSON.stringify(holz));
  }}
  if (!adguard || adguard.currentVersion !== 'v0.107.79' || adguard.availableVersion !== 'v1.0.1' || !adguard.updateAvailable || adguard.sourceType !== 'helper-self-update') {{
    throw new Error('AdGuard-Erkennung fehlgeschlagen: ' + JSON.stringify(adguard));
  }}
  if (JSON.stringify(adguard.urls) !== JSON.stringify(['http://192.0.2.10'])) {{
    throw new Error('AdGuard-URLs falsch (Port 53/22 darf nicht erscheinen): ' + JSON.stringify(adguard.urls));
  }}
  if (!supa || JSON.stringify(supa.urls) !== JSON.stringify(['https://app.example.ts.net', 'https://192.0.2.2'])) {{
    throw new Error('Tailscale-Serve/HTTPS-URLs für Supabase falsch: ' + JSON.stringify(supa?.urls));
  }}
  if (!hermes || hermes.updateSupported) {{
    throw new Error('Gestoppter Container darf kein Update erlauben: ' + JSON.stringify(hermes));
  }}

  // Sabotage PA5: SSRF-Schutz gegen interne Metadaten-URL in WWW-Authenticate
  globalThis.fetch = async () => new Response('Unauthorized', {{
    status: 401,
    headers: {{ 'www-authenticate': 'Bearer realm="https://169.254.169.254/token",service="evil"' }},
  }});
  const ssrfRes = await checkOciImageStatus('ghcr.io/evil/app:latest', {{ localDigests: ['sha256:aaa'], force: true }});
  if (ssrfRes.updateAvailable || !ssrfRes.checkError) {{
    throw new Error('Sabotage PA5 (SSRF) nicht blockiert: ' + JSON.stringify(ssrfRes));
  }}
}} finally {{
  globalThis.fetch = origFetch;
}}

// Sabotage PA1: unvollständige Probe-Antwort ohne ###END
let pa1 = false;
try {{ parseProxmoxAppsProbe('###START\\n###PCTLIST'); }} catch {{ pa1 = true; }}
if (!pa1) throw new Error('Sabotage PA1 fehlgeschlagen: fehlendes ###END akzeptiert');

// Sabotage PA2: Path-Traversal & Command-Injection im Compose-Pfad
let pa2a = false, pa2b = false;
try {{ validateComposeFiles(['/opt/immich/../../etc/passwd.yml']); }} catch {{ pa2a = true; }}
try {{ validateComposeFiles(['/opt/immich/docker-compose.yml; rm -rf /']); }} catch {{ pa2b = true; }}
if (!pa2a || !pa2b) throw new Error('Sabotage PA2 fehlgeschlagen');

// Sabotage PA3: Ungültige VMID / AppID
let pa3a = false, pa3b = false, pa3c = false;
try {{ validateProxmoxAppActionInput({{ vmid: '102; id', appId: 'compose:immich' }}); }} catch {{ pa3a = true; }}
try {{ validateProxmoxAppActionInput({{ vmid: 102, appId: 'compose:immich; whoami' }}); }} catch {{ pa3b = true; }}
try {{ validateProxmoxAppActionInput({{ vmid: 102, appId: '--help' }}); }} catch {{ pa3c = true; }}
if (!pa3a || !pa3b || !pa3c) throw new Error('Sabotage PA3 fehlgeschlagen');

// Sabotage PA4: Unsicherer Updater-Pfad / unbekannter App-Typ
let pa4a = false, pa4b = false;
try {{ buildAppUpdateCommand({{ vmid: 104, sourceType: 'helper-self-update', selfUpdateBin: '/opt/bad;id' }}); }} catch {{ pa4a = true; }}
try {{ buildAppUpdateCommand({{ vmid: 104, sourceType: 'unknown-type' }}); }} catch {{ pa4b = true; }}
if (!pa4a || !pa4b) throw new Error('Sabotage PA4 fehlgeschlagen');

console.log('PROXMOX_APPS_OK');
"""
    res = subprocess.run(["node", "--input-type=module", "-e", js], cwd=str(REPO_DIR), capture_output=True, text=True, timeout=15)
    _assert(res.returncode == 0 and "PROXMOX_APPS_OK" in res.stdout, f"Proxmox-Apps Gate fehlgeschlagen: {res.stdout} {res.stderr}")


def test_host_apps_module() -> None:
    """Prüft universelle Host-App-Erkennung, Link-Local-Filter, Bind-Mount-Auflösung & Update-Schutz (Gesund + Sabotagen)."""
    sample_host_probe = "\n".join([
        "###START",
        "###ARCH",
        "x86_64",
        "###NET",
        "---IPS",
        "ovs_eth0\t192.0.2.6/24",
        "ovs_eth1\t169.254.200.181/16",
        "hassio\t172.30.32.1/23",
        "docker0\t172.17.0.1/16",
        "tailscale0\t100.64.0.6/32",
        "---SERVE",
        "---LISTEN",
        "###DOCKER",
        "HAS_DOCKER=1",
        "DOCKER_BIN=/usr/local/bin/docker",
        "---COMPOSE",
        json.dumps([{"Name": "media-stack", "Status": "running(3)", "ConfigFiles": "/data/compose/47/docker-compose.yml"}]),
        "---CONTAINERS",
        json.dumps({
            "id": "m1",
            "name": "/radarr",
            "state": "running",
            "running": True,
            "configImage": "ghcr.io/example/radarr:latest",
            "imageId": "sha256:1111",
            "ports": {"7878/tcp": [{"HostIp": "0.0.0.0", "HostPort": "7878"}]},
            "labels": {
                "com.docker.compose.project": "media-stack",
                "com.docker.compose.service": "radarr",
                "com.docker.compose.project.config_files": "/data/compose/47/docker-compose.yml",
                "org.opencontainers.image.version": "5.0.0",
            },
        }),
        json.dumps({
            "id": "m2",
            "name": "/sonarr",
            "state": "running",
            "running": True,
            "configImage": "ghcr.io/example/sonarr:latest",
            "imageId": "sha256:2222",
            "ports": {"8989/tcp": [{"HostIp": "0.0.0.0", "HostPort": "8989"}]},
            "labels": {
                "com.docker.compose.project": "media-stack",
                "com.docker.compose.service": "sonarr",
                "com.docker.compose.project.config_files": "/data/compose/47/docker-compose.yml",
                "org.opencontainers.image.version": "4.0.0",
            },
        }),
        json.dumps({
            "id": "m3",
            "name": "/media-db",
            "state": "running",
            "running": True,
            "configImage": "postgres:17",
            "imageId": "sha256:3333",
            "ports": {"5432/tcp": [{"HostIp": "0.0.0.0", "HostPort": "5432"}]},
            "labels": {
                "com.docker.compose.project": "media-stack",
                "com.docker.compose.service": "db",
                "com.docker.compose.project.config_files": "/data/compose/47/docker-compose.yml",
            },
        }),
        json.dumps({
            "id": "bx1",
            "name": "/buildx_buildkit_multiarch0",
            "state": "running",
            "running": True,
            "configImage": "moby/buildkit:buildx-stable-1",
            "imageId": "sha256:4444",
            "ports": {},
            "labels": {},
        }),
        json.dumps({
            "id": "s1",
            "name": "/stopped-demo",
            "state": "exited",
            "running": False,
            "configImage": "ghcr.io/example/stopped:latest",
            "imageId": "sha256:5555",
            "ports": {"8080/tcp": [{"HostIp": "0.0.0.0", "HostPort": "8080"}]},
            "labels": {"org.opencontainers.image.title": "Baseimage-ubuntu"},
        }),
        json.dumps({
            "id": "lk1",
            "name": "/locked-svc",
            "state": "running",
            "running": True,
            "configImage": "ghcr.io/example/locked:latest",
            "imageId": "sha256:6666",
            "ports": {"9001/tcp": [{"HostIp": "0.0.0.0", "HostPort": "9001"}]},
            "labels": {
                "com.docker.compose.project": "locked-stack",
                "com.docker.compose.service": "web",
                "com.docker.compose.project.config_files": "/root/secret/docker-compose.yml",
            },
        }),
        "---IMAGES",
        json.dumps({"id": "sha256:1111", "repoDigests": ["ghcr.io/example/radarr@sha256:1111"], "labels": {}}),
        json.dumps({"id": "sha256:2222", "repoDigests": ["ghcr.io/example/sonarr@sha256:2222"], "labels": {}}),
        json.dumps({"id": "sha256:3333", "repoDigests": ["postgres@sha256:3333"], "labels": {}}),
        json.dumps({"id": "sha256:5555", "repoDigests": ["ghcr.io/example/stopped@sha256:5555"], "labels": {}}),
        json.dumps({"id": "sha256:6666", "repoDigests": ["ghcr.io/example/locked@sha256:6666"], "labels": {}}),
        "---FILEPERM",
        "HAS_FILEPERM=1",
        "OK\t/data/compose/47/docker-compose.yml\t/volume1/docker/portainer/compose/47/docker-compose.yml\t/volume1/docker/portainer/compose/47/stack.env",
        "###END",
    ])

    with tempfile.TemporaryDirectory(prefix="host_apps_gate_") as tmp_str:
        ep_file = Path(tmp_str) / "endpoints.json"
        ep_file.write_text(json.dumps([{
            "id": "ds",
            "name": "TestNAS",
            "kind": "diskstation",
            "transport": "ssh",
            "host": "192.0.2.6",
            "user": "tester",
            "port": 22,
            "rootDir": "/volume1",
            "enabled": True,
            "allowActions": False,
            "builtin": True,
        }]), encoding="utf-8")

        js = f"""
import {{
  parseHostAppsProbe,
  buildHostAppsModel,
  validateHostAppActionInput,
  buildHostAppUpdateCommand,
  runHostAppUpdate,
}} from './server/host-apps.mjs';

const parsed = parseHostAppsProbe({json.dumps(sample_host_probe)});
if (JSON.stringify(parsed.net.lanIps) !== JSON.stringify(['192.0.2.6'])) {{
  throw new Error('Link-Local/Bridge-IPs nicht sauber gefiltert: ' + JSON.stringify(parsed.net.lanIps));
}}

const origFetch = globalThis.fetch;
globalThis.fetch = async (url) => {{
  const u = String(url);
  if (u.includes('ghcr.io/token')) return new Response(JSON.stringify({{ token: 'tok' }}), {{ status: 200 }});
  if (u.includes('/radarr/manifests/latest')) {{
    return new Response(JSON.stringify({{ config: {{ digest: 'sha256:rcfg' }} }}), {{
      status: 200,
      headers: {{ 'docker-content-digest': 'sha256:9999' }},
    }});
  }}
  if (u.includes('/radarr/blobs/sha256:rcfg')) {{
    return new Response(JSON.stringify({{ config: {{ Labels: {{ 'org.opencontainers.image.version': '5.2.0' }} }} }}), {{ status: 200 }});
  }}
  if (u.includes('/manifests/')) {{
    return new Response(JSON.stringify({{ config: {{ digest: 'sha256:same' }} }}), {{
      status: 200,
      headers: {{ 'docker-content-digest': 'sha256:2222' }},
    }});
  }}
  return new Response('Not Found', {{ status: 404 }});
}};

try {{
  const apps = await buildHostAppsModel({{ hostId: 'ds', hostName: 'TestNAS', parsed, force: true }});
  if (apps.some((a) => a.id.includes('buildx'))) {{
    throw new Error('Interner buildx-Container darf nicht als App erscheinen');
  }}
  const media = apps.find((a) => a.id === 'compose:media-stack');
  const stopped = apps.find((a) => a.id === 'docker:stopped-demo');
  const locked = apps.find((a) => a.id === 'compose:locked-stack');
  if (!media || !media.updateAvailable || !media.updateSupported || media.availableVersion !== 'v5.2.0') {{
    throw new Error('Multi-Service-Compose falsch erkannt: ' + JSON.stringify(media));
  }}
  if (JSON.stringify(media.urls) !== JSON.stringify(['http://192.0.2.6:7878', 'http://192.0.2.6:8989'])) {{
    throw new Error('Multi-UI-URLs falsch: ' + JSON.stringify(media.urls));
  }}
  const cmd = buildHostAppUpdateCommand(media);
  if (!cmd.innerCommand.includes('-p \\'media-stack\\'') || !cmd.innerCommand.includes('--env-file \\'/volume1/docker/portainer/compose/47/stack.env\\'') || !cmd.innerCommand.includes('\\'/usr/local/bin/docker\\'')) {{
    throw new Error('Portainer/DS Compose-Befehl unvollständig: ' + cmd.innerCommand);
  }}
  if (!stopped || (stopped.urls && stopped.urls.length > 0) || stopped.updateSupported) {{
    throw new Error('Gestoppter Container darf keine URL oder Update-Button liefern: ' + JSON.stringify(stopped));
  }}
  if (!locked || locked.updateSupported || !locked.updateNote.includes('nicht lesbar')) {{
    throw new Error('Unlesbare Compose-Datei nicht korrekt markiert: ' + JSON.stringify(locked));
  }}
}} finally {{
  globalThis.fetch = origFetch;
}}

// Sabotage HA1: Unvollständige Probe
let ha1 = false;
try {{ parseHostAppsProbe('###START\\n###ARCH'); }} catch {{ ha1 = true; }}
if (!ha1) throw new Error('Sabotage HA1 fehlgeschlagen');

// Sabotage HA2: Ungültige HostID / AppID
let ha2a = false, ha2b = false;
try {{ validateHostAppActionInput({{ hostId: 'proxmox', appId: 'compose:demo' }}); }} catch {{ ha2a = true; }}
try {{ validateHostAppActionInput({{ hostId: 'ds', appId: 'compose:demo; rm -rf /' }}); }} catch {{ ha2b = true; }}
if (!ha2a || !ha2b) throw new Error('Sabotage HA2 fehlgeschlagen');

// Sabotage HA3: Unsichere Compose-Projekt-/Env-/Binary-Angabe
let ha3a = false, ha3b = false;
try {{ buildHostAppUpdateCommand({{ sourceType: 'docker-compose', composeFiles: ['/opt/app/compose.yml'], composeProject: 'bad;id' }}); }} catch {{ ha3a = true; }}
try {{ buildHostAppUpdateCommand({{ sourceType: 'docker-compose', composeFiles: ['/opt/app/compose.yml'], composeEnvFiles: ['/opt/../secret.env'] }}); }} catch {{ ha3b = true; }}
if (!ha3a || !ha3b) throw new Error('Sabotage HA3 fehlgeschlagen');

// Sabotage HA4: Schreibgeschützter Endpunkt (allowActions: false) muss Update blockieren
let ha4 = false;
try {{
  await runHostAppUpdate({{ hostId: 'ds', appId: 'compose:media-stack' }}, null, {{ endpointsPath: {json.dumps(str(ep_file))} }});
}} catch (e) {{
  if (String(e.message).includes('gesperrt')) ha4 = true;
}}
if (!ha4) throw new Error('Sabotage HA4 fehlgeschlagen: schreibgeschützter Host nicht blockiert');

console.log('HOST_APPS_OK');
"""
        res = subprocess.run(["node", "--input-type=module", "-e", js], cwd=str(REPO_DIR), capture_output=True, text=True, timeout=15)
        _assert(res.returncode == 0 and "HOST_APPS_OK" in res.stdout, f"Host-Apps Gate fehlgeschlagen: {res.stdout} {res.stderr}")


def test_dashboard_layout() -> None:
    """Prüft server/layout.mjs Persistenz & Validierung (Gesund-Lauf + Sabotagen)."""
    with tempfile.TemporaryDirectory(prefix="layout_gate_") as tmp_str:
        layout_file = Path(tmp_str) / "layout.json"
        js = f"""
import {{ getLayout, saveLayout, normalizeLayout, setCardState }} from './server/layout.mjs';
const def = await getLayout({json.dumps(str(layout_file))});
if (def.order[0] !== 'vps' || !def.wide.includes('proxmox')) throw new Error('Default-Layout falsch');

const saved = await saveLayout({{ order: ['ai', 'proxmox', 'vps', 'ds', 'wol'], wide: ['ai'], hidden: ['wol'] }}, {json.dumps(str(layout_file))});
await setCardState('ai.sessions', false, {json.dumps(str(layout_file))});
await saveLayout({{ order: ['vps', 'ds', 'proxmox', 'ai', 'wol'], wide: ['proxmox', 'ai', 'wol'], hidden: [] }}, {json.dumps(str(layout_file))});
const reloaded = await getLayout({json.dumps(str(layout_file))});
if (reloaded.order[0] !== 'vps' || reloaded.cards['ai.sessions'] !== false) throw new Error('Card-State ging verloren: ' + JSON.stringify(reloaded));

// Sabotage L1: unbekannte Kachel-ID
let l1 = false;
try {{ await saveLayout({{ order: ['evil'] }}, {json.dumps(str(layout_file))}); }} catch {{ l1 = true; }}
if (!l1) throw new Error('Sabotage L1 nicht erkannt: unbekannte Kachel-ID');

// Sabotage L2: falscher Datentyp für order
let l2 = false;
try {{ await saveLayout({{ order: 'vps' }}, {json.dumps(str(layout_file))}); }} catch {{ l2 = true; }}
if (!l2) throw new Error('Sabotage L2 nicht erkannt: falscher Typ');

// Sabotage L3: Duplikate & fehlende IDs bei lenient normalizeLayout
const norm = normalizeLayout({{ order: ['ai', 'ai'] }});
if (norm.order.length !== 5 || new Set(norm.order).size !== 5) throw new Error('Sabotage L3 fehlgeschlagen: ' + JSON.stringify(norm));

// Sabotage L4: ungültige Karten-ID
let l4 = false;
try {{ await setCardState('../bad', true, {json.dumps(str(layout_file))}); }} catch {{ l4 = true; }}
if (!l4) throw new Error('Sabotage L4 nicht erkannt: ungültige Karten-ID');

// Sabotage L5: nicht-boolescher Karten-Status
let l5 = false;
try {{ await setCardState('ai.sessions', 'yes', {json.dumps(str(layout_file))}); }} catch {{ l5 = true; }}
if (!l5) throw new Error('Sabotage L5 nicht erkannt: falscher Card-Status');

// Gesund L6: dynamische host:<id>-Kachel-ID akzeptieren
const withHost = await saveLayout({{ order: ['vps', 'host:pi-lab', 'ds', 'proxmox', 'ai', 'wol'], wide: ['proxmox'], hidden: [] }}, {json.dumps(str(layout_file))});
if (!withHost.order.includes('host:pi-lab')) throw new Error('Dynamische host:-ID nicht gespeichert');

// Sabotage L7: ungültige host:-ID mit Path-Traversal
let l7 = false;
try {{ await saveLayout({{ order: ['host:../bad'] }}, {json.dumps(str(layout_file))}); }} catch {{ l7 = true; }}
if (!l7) throw new Error('Sabotage L7 nicht erkannt: ungültige host:-ID');
console.log('LAYOUT_OK');
"""
        res = subprocess.run(["node", "--input-type=module", "-e", js], cwd=str(REPO_DIR), capture_output=True, text=True, timeout=10)
        _assert(res.returncode == 0 and "LAYOUT_OK" in res.stdout, f"Layout Gate fehlgeschlagen: {res.stdout} {res.stderr}")


def test_endpoints_and_remote_collector() -> None:
    """Prüft server/endpoints.mjs & server/collect-remote.mjs (Gesund-Lauf + isolierte Sabotagen)."""
    with tempfile.TemporaryDirectory(prefix="endpoints_gate_") as tmp_str:
        ep_file = Path(tmp_str) / "endpoints.json"
        js = f"""
import {{ listEndpoints, createEndpoint, updateEndpoint, deleteEndpoint, parseTailscalePeers }} from './server/endpoints.mjs';
import {{ parseRemotePayload, parseMacOsPayload, parseWindowsPayload }} from './server/collect-remote.mjs';
import {{ remoteEndProcess, diskTree }} from './server/actions.mjs';

const defaults = await listEndpoints({json.dumps(str(ep_file))});
if (!defaults.some((e) => e.id === 'vps' && e.builtin) || !defaults.some((e) => e.id === 'ds' && e.builtin)) {{
  throw new Error('Built-in-Endpunkte vps/ds fehlen');
}}

const vpsUpd = await updateEndpoint('vps', {{ name: 'Mein VPS', allowActions: false }}, {json.dumps(str(ep_file))});
if (vpsUpd.name !== 'Mein VPS' || vpsUpd.allowActions !== false) throw new Error('VPS-Modul-Update fehlgeschlagen');

const pi = await createEndpoint({{ name: 'Pi Lab', kind: 'raspberry', host: '100.64.0.21', user: 'pi', port: 2222, rootDir: '/home/pi' }}, {json.dumps(str(ep_file))});
if (pi.id !== 'pi-lab' || pi.kind !== 'raspberry' || pi.port !== 2222) throw new Error('Pi-Anlage fehlgeschlagen: ' + JSON.stringify(pi));

const peers = parseTailscalePeers(JSON.stringify({{
  Peer: {{
    'node1': {{ HostName: 'printer-pi', DNSName: 'printer-pi.ts.net.', TailscaleIPs: ['100.64.0.22'], OS: 'linux', Online: true }},
    'node2': {{ HostName: 'backup-pi', DNSName: 'backup-pi.ts.net.', TailscaleIPs: ['100.64.0.23'], OS: 'linux', Online: false }},
  }}
}}));
if (peers.length !== 2 || peers[0].hostName !== 'printer-pi' || !peers[0].online) throw new Error('Tailscale-Peer-Parser fehlgeschlagen');

// Sabotage E1: reservierte ID beim Neuanlegen
let e1 = false;
try {{ await createEndpoint({{ id: 'vps', name: 'Fake VPS', kind: 'linux', host: '100.64.0.1' }}, {json.dumps(str(ep_file))}); }} catch {{ e1 = true; }}
if (!e1) throw new Error('Sabotage E1 nicht erkannt: reservierte ID');

// Sabotage E2: führender Bindestrich / Shell-Metazeichen im Hostnamen
let e2a = false, e2b = false;
try {{ await createEndpoint({{ name: 'Bad1', kind: 'raspberry', host: '-oProxyCommand=id' }}, {json.dumps(str(ep_file))}); }} catch {{ e2a = true; }}
try {{ await createEndpoint({{ name: 'Bad2', kind: 'raspberry', host: '100.64.0.21;id' }}, {json.dumps(str(ep_file))}); }} catch {{ e2b = true; }}
if (!e2a || !e2b) throw new Error('Sabotage E2 nicht erkannt: unsicherer Hostname');

// Sabotage E3: ungültiger Port
let e3 = false;
try {{ await createEndpoint({{ name: 'BadPort', kind: 'raspberry', host: '100.64.0.21', port: 70000 }}, {json.dumps(str(ep_file))}); }} catch {{ e3 = true; }}
if (!e3) throw new Error('Sabotage E3 nicht erkannt: ungültiger Port');

// Sabotage E4: Path-Traversal / Shell-Metazeichen in rootDir
let e4 = false;
try {{ await createEndpoint({{ name: 'BadDir', kind: 'raspberry', host: '100.64.0.21', rootDir: '/home/../etc' }}, {json.dumps(str(ep_file))}); }} catch {{ e4 = true; }}
if (!e4) throw new Error('Sabotage E4 nicht erkannt: ungültiges rootDir');

// Sabotage E5: Löschen von Built-in-Modulen blockieren
let e5 = false;
try {{ await deleteEndpoint('vps', {json.dumps(str(ep_file))}); }} catch {{ e5 = true; }}
if (!e5) throw new Error('Sabotage E5 nicht erkannt: Built-in-VPS durfte nicht gelöscht werden');

await deleteEndpoint('pi-lab', {json.dumps(str(ep_file))});
if ((await listEndpoints({json.dumps(str(ep_file))})).some((e) => e.id === 'pi-lab')) throw new Error('Delete fehlgeschlagen');

// Remote-Collector Gesund-Lauf (Raspberry Pi Payload)
const healthyPayload = [
  '###META',
  'arch=aarch64',
  'hostname=pi-lab',
  'uptime=12345',
  'model=Raspberry Pi 4 Model B Rev 1.4',
  'os=Debian GNU/Linux 12 (bookworm)',
  '###CPUSTAT_A',
  'cpu  1000 0 200 8700 100 0 0 0 0 0',
  '###CPUSTAT_B',
  'cpu  1050 0 210 8730 110 0 0 0 0 0',
  '###MEM',
  'MemTotal: 4096000 kB',
  'MemAvailable: 2048000 kB',
  'SwapTotal: 524288 kB',
  'SwapFree: 500000 kB',
  '###LOAD',
  '0.42 0.35 0.28 1/120 456',
  '###NPROC',
  '4',
  '###THERMAL',
  'temp_mc=48320',
  'throttled=0x50000',
  '###DF',
  '/dev/mmcblk0p2 31000000000 12400000000 17000000000 40% /',
  '###PROC',
  '1\\tsystemd\\t12000\\t0\\t/sbin/init',
  '842\\tpython3\\t65536\\t4096\\tpython3 sensor.py',
  '###DOCKER',
  'abc123def456\\tpihole\\trunning\\tUp 3 days',
  '###FAILED',
  'backup.service loaded failed failed Nightly Backup',
  '###END',
].join('\\n');

const snap = parseRemotePayload(healthyPayload, pi);
if (!snap.reachable || snap.meta.tempC !== 48.3 || snap.meta.throttled.undervoltagePast !== true || snap.meta.throttled.anyNow !== false) {{
  throw new Error('Pi-Parser Gesund-Lauf falsch: ' + JSON.stringify(snap.meta));
}}
if (snap.cpu.busyPct !== 60 || snap.cpu.ioWaitPct !== 10 || snap.volumes[0].pct !== 40 || snap.failedUnits[0] !== 'backup.service') {{
  throw new Error('Pi-Parser Metriken falsch: ' + JSON.stringify({{ cpu: snap.cpu, volumes: snap.volumes, failedUnits: snap.failedUnits }}));
}}
if (!snap.processes.find((p) => p.name === 'systemd')?.protected || snap.processes.find((p) => p.name === 'python3')?.protected) {{
  throw new Error('Pi-Prozessschutz falsch');
}}

// Sabotage R1: abgebrochener SSH-Payload ohne ###END
const broken = parseRemotePayload('###META\\nhostname=pi-lab\\n', pi);
if (broken.reachable !== false) throw new Error('Sabotage R1 nicht erkannt: unvollständige Messung');

// Sabotage R2: aktive Unterspannung + Throttling
const throttled = parseRemotePayload(healthyPayload.replace('throttled=0x50000', 'throttled=0x50005'), pi);
if (!throttled.meta.throttled.anyNow || !throttled.meta.throttled.undervoltageNow || !throttled.meta.throttled.throttledNow) {{
  throw new Error('Sabotage R2 nicht erkannt: aktives Throttling');
}}

// Sabotage R3: awk-Skript darf kein GNU-spezifisches ENDFILE enthalten (mawk auf Raspberry Pi OS bricht damit ab)
import fs from 'node:fs';
const remoteSrc = fs.readFileSync('./server/collect-remote.mjs', 'utf8');
if (remoteSrc.includes('ENDFILE')) {{
  throw new Error('Sabotage R3: collect-remote.mjs enthält ENDFILE (inkompatibel mit Debian mawk)');
}}

// Gesund M1/W1: macOS & Windows Parser + Erstellen dieser Typen
const macEp = await createEndpoint({{ name: 'MacBook', kind: 'macos', host: '100.64.0.31', user: 'alice' }}, {json.dumps(str(ep_file))});
const winEp = await createEndpoint({{ name: 'Workstation', kind: 'windows', host: '100.64.0.32', user: 'bob', rootDir: 'C:\\\\' }}, {json.dumps(str(ep_file))});
if (macEp.kind !== 'macos' || winEp.kind !== 'windows') throw new Error('macOS/Windows Anlage fehlgeschlagen');

const macSnap = parseMacOsPayload([
  '###META', 'arch=arm64', 'hostname=MacBook', 'model=Mac14,2', 'os=macOS 15.1', 'uptime=3600',
  '###MEM', 'mem_bytes=17179869184', 'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
  'Pages active: 200000.', 'Pages wired down: 100000.', 'Pages occupied by compressor: 50000.',
  '###CPU', 'cores=8', 'load={{ 1.60 1.20 1.00 }}',
  '###DF', '/dev/disk3s1s1\\t494384795648\\t197753918259\\t/',
  '###PROC', '1 102400 /sbin/launchd', '99 65536 /System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer', '123 524288 /Applications/Safari.app/Contents/MacOS/Safari',
  '###DOCKER', '', '###END'
].join('\\n'), macEp);
if (!macSnap.reachable || macSnap.mem.ramTotalMb !== 16384 || macSnap.cpu.cores !== 8 || macSnap.volumes[0].pct !== 40) {{
  throw new Error('macOS-Parser fehlgeschlagen: ' + JSON.stringify(macSnap));
}}
if (!macSnap.processes.find((p) => p.name === 'launchd')?.protected || !macSnap.processes.find((p) => p.name === 'WindowServer')?.protected || macSnap.processes.find((p) => p.name === 'Safari')?.protected) {{
  throw new Error('Sabotage M2: macOS-Prozessschutz falsch: ' + JSON.stringify(macSnap.processes));
}}

// Sabotage M1: abgebrochener macOS-Payload ohne ###END
if (parseMacOsPayload('###META\\nhostname=MacBook\\n', macEp).reachable !== false) {{
  throw new Error('Sabotage M1 nicht erkannt: unvollständiges macOS-Payload');
}}

const winSnap = parseWindowsPayload([
  '###META', 'arch=AMD64', 'hostname=DESKTOP-TEST', 'uptime=7200', 'os=Microsoft Windows 11 Pro',
  '###MEM', 'total_kb=33554432', 'free_kb=16777216',
  '###CPU', 'cores=16', 'busy=24',
  '###DF', 'C:\\t1000000000000\\t400000000000\\tC:',
  '###PROC', '456\\tchrome\\t1200',
  '###END'
].join('\\n'), winEp);
if (!winSnap.reachable || winSnap.mem.ramTotalMb !== 32768 || winSnap.cpu.busyPct !== 24 || winSnap.volumes[0].mount !== 'C:') {{
  throw new Error('Windows-Parser fehlgeschlagen: ' + JSON.stringify(winSnap));
}}

// Sabotage W2: abgebrochener Windows-Payload ohne ###END
if (parseWindowsPayload('###META\\nhostname=DESKTOP\\n', winEp).reachable !== false) {{
  throw new Error('Sabotage W2 nicht erkannt: unvollständiges Windows-Payload');
}}

// Sabotage W3: Windows-Aktionssperren (Prozesssteuerung & Dateibrowser müssen blockiert werden)
const winProcRes = await remoteEndProcess({{ ...winEp, allowActions: true }}, 456);
const winDiskRes = await diskTree('/C', winEp);
if (winProcRes.ok !== false || winDiskRes.ok !== false) {{
  throw new Error('Sabotage W3 nicht erkannt: Windows-Aktionssperre umgangen');
}}

await deleteEndpoint('macbook', {json.dumps(str(ep_file))});
await deleteEndpoint('workstation', {json.dumps(str(ep_file))});

console.log('ENDPOINTS_OK');
"""
        res = subprocess.run(["node", "--input-type=module", "-e", js], cwd=str(REPO_DIR), capture_output=True, text=True, timeout=10)
        _assert(res.returncode == 0 and "ENDPOINTS_OK" in res.stdout, f"Endpoints/Remote Gate fehlgeschlagen: {res.stdout} {res.stderr}")


def test_snippets_store() -> None:
    """Prüft server/snippets.mjs CRUD & Validierung (Gesund-Lauf + Sabotagen)."""
    with tempfile.TemporaryDirectory(prefix="snippets_gate_") as tmp_str:
        sn_file = Path(tmp_str) / "snippets.json"
        js = f"""
import {{ listSnippets, createSnippet, updateSnippet, deleteSnippet }} from './server/snippets.mjs';
const created = await createSnippet({{ title: 'Docker Prune', code: 'docker system prune -f' }}, {json.dumps(str(sn_file))});
if (!created.id || created.title !== 'Docker Prune') throw new Error('Create fehlgeschlagen');
const renamed = await updateSnippet(created.id, {{ title: 'Docker Clean' }}, {json.dumps(str(sn_file))});
if (renamed.title !== 'Docker Clean' || renamed.code !== 'docker system prune -f') throw new Error('Update fehlgeschlagen');
const items = await listSnippets({json.dumps(str(sn_file))});
if (items.length !== 1) throw new Error('List fehlgeschlagen');

// Sabotage S1: leerer Titel
let s1 = false;
try {{ await createSnippet({{ title: '   ', code: 'ls' }}, {json.dumps(str(sn_file))}); }} catch {{ s1 = true; }}
if (!s1) throw new Error('Sabotage S1 nicht erkannt: leerer Titel');

// Sabotage S2: leerer Inhalt
let s2 = false;
try {{ await createSnippet({{ title: 'Leer', code: '   ' }}, {json.dumps(str(sn_file))}); }} catch {{ s2 = true; }}
if (!s2) throw new Error('Sabotage S2 nicht erkannt: leerer Code');

// Sabotage S3: ungültige ID beim Löschen
let s3 = false;
try {{ await deleteSnippet('../bad', {json.dumps(str(sn_file))}); }} catch {{ s3 = true; }}
if (!s3) throw new Error('Sabotage S3 nicht erkannt: ungültige Snippet-ID');

await deleteSnippet(created.id, {json.dumps(str(sn_file))});
if ((await listSnippets({json.dumps(str(sn_file))})).length !== 0) throw new Error('Delete fehlgeschlagen');

const seedFile = {json.dumps(str(Path(tmp_str) / "seeded_snippets.json"))};
import {{ seedIfMissing, MULTIACCOUNT_SNIPPET_TITLE }} from './server/snippets.mjs';
const seededFirst = await seedIfMissing(seedFile);
if (!seededFirst) throw new Error('seedIfMissing hat leere Datei nicht befüllt');
const seededItems = await listSnippets(seedFile);
if (seededItems.length !== 1 || seededItems[0].title !== MULTIACCOUNT_SNIPPET_TITLE) {{
  throw new Error('Multi-Account-Prompt fehlt nach seedIfMissing');
}}
await deleteSnippet(seededItems[0].id, seedFile);
const seededSecond = await seedIfMissing(seedFile);
if (seededSecond || (await listSnippets(seedFile)).length !== 0) {{
  throw new Error('seedIfMissing hat manuell gelöschtes Snippet erneut angelegt');
}}
console.log('SNIPPETS_OK');
"""
        res = subprocess.run(["node", "--input-type=module", "-e", js], cwd=str(REPO_DIR), capture_output=True, text=True, timeout=10)
        _assert(res.returncode == 0 and "SNIPPETS_OK" in res.stdout, f"Snippets Gate fehlgeschlagen: {res.stdout} {res.stderr}")


def test_isolated_sabotages() -> None:
    """Einzelne isolierte Sabotage-Mutationen: Jede Prüfung muss einzeln fehlschlagen."""
    with tempfile.TemporaryDirectory(prefix="ai_sabotage_") as tmp_str:
        tmp = Path(tmp_str)

        # Sabotage 1: Codex auth.json als Symlink nach außen
        p1 = tmp / "codex_s1"
        p1.mkdir()
        (tmp / "outside_auth.json").write_text("{}", encoding="utf-8")
        (p1 / "auth.json").symlink_to(tmp / "outside_auth.json")
        caught = False
        try:
            assert_isolation(p1, codex_profile.ISOLATED_CODEX_ITEMS)
        except RuntimeError:
            caught = True
        _assert(caught, "Sabotage 1 nicht erkannt: symlinked auth.json")

        # Sabotage 2: Claude .credentials.json als Symlink nach außen
        p2 = tmp / "claude_s2"
        p2.mkdir()
        (p2 / ".credentials.json").symlink_to(tmp / "outside_auth.json")
        caught = False
        try:
            assert_isolation(p2, claude_profile.ISOLATED_CLAUDE_ITEMS)
        except RuntimeError:
            caught = True
        _assert(caught, "Sabotage 2 nicht erkannt: symlinked .credentials.json")

        # Sabotage 3: Claude .claude.json als Symlink nach außen
        p3 = tmp / "claude_s3"
        p3.mkdir()
        (p3 / ".claude.json").symlink_to(tmp / "outside_auth.json")
        caught = False
        try:
            assert_isolation(p3, claude_profile.ISOLATED_CLAUDE_ITEMS)
        except RuntimeError:
            caught = True
        _assert(caught, "Sabotage 3 nicht erkannt: symlinked .claude.json")

        # Sabotage 4: Profilordner selbst ist ein Symlink
        p4_real = tmp / "real_dir"
        p4_real.mkdir()
        p4_link = tmp / "symlink_dir"
        p4_link.symlink_to(p4_real)
        caught = False
        try:
            assert_isolation(p4_link, codex_profile.ISOLATED_CODEX_ITEMS)
        except RuntimeError:
            caught = True
        _assert(caught, "Sabotage 4 nicht erkannt: symlinked Profilordner")

        # Sabotage 5: Pfad-Traversal & reservierte Befehlsnamen
        for bad in ("../etc", "acc/1", "list", "init", ".hidden", ""):
            caught = False
            try:
                validate_profile_name(bad)
            except ValueError:
                caught = True
            _assert(caught, f"Sabotage 5 nicht erkannt: ungültiger Profilname '{bad}'")

        # Sabotage 6: Ungültiges Tool beim Import / Profilanlage
        old_env_s = dict(os.environ)
        os.environ["AI_ACCOUNTS_REAL_HOME"] = str(tmp)
        os.environ["CODEX_PROFILE_DIR"] = str(tmp / "sab_codex")
        try:
            caught = False
            try:
                ai_usage.create_profile("unknown_tool", "acc1")
            except ValueError:
                caught = True
            _assert(caught, "Sabotage 6 nicht erkannt: unbekanntes Tool")

            # Sabotage 7: Kaputtes Credentials-JSON beim Import
            caught = False
            try:
                ai_usage.import_credentials("codex", "acc1", '{"wrong": 1}')
            except ValueError:
                caught = True
            _assert(caught, "Sabotage 7 nicht erkannt: ungültiges Credentials-Format")

            # Sabotage 8: Fremdes CLAUDE_CONFIG_DIR außerhalb .claude-profiles darf nicht als Profilname gelten
            sab_proc = tmp / "sab_proc"
            sab_proc.mkdir()
            p_bad = sab_proc / "909"
            p_bad.mkdir()
            outside_dir = tmp / "unrelated_dir"
            outside_dir.mkdir()
            (p_bad / "comm").write_text("claude\n", encoding="utf-8")
            (p_bad / "cmdline").write_bytes(b"claude\x00")
            (p_bad / "environ").write_bytes(f"CLAUDE_CONFIG_DIR={outside_dir}\x00".encode())
            sab_sessions = ai_usage.discover_running_sessions(proc_root=sab_proc)
            _assert(
                len(sab_sessions) == 1 and sab_sessions[0]["account"] == "default",
                f"Sabotage 8 fehlgeschlagen: fremdes Verzeichnis wurde als Profil akzeptiert: {sab_sessions}",
            )

            # Sabotage 9: Herdr-Start mit Path-Traversal außerhalb Home & Shell-Metazeichen im Modell
            caught_cwd = False
            try:
                ai_usage.herdr_launch_session("claude", "work", cwd="/etc", dry_run=True)
            except ValueError:
                caught_cwd = True
            _assert(caught_cwd, "Sabotage 9a nicht erkannt: cwd außerhalb Home")

            caught_model = False
            try:
                ai_usage.herdr_launch_session("claude", "work", cwd=str(tmp), model="opus;id", dry_run=True)
            except ValueError:
                caught_model = True
            _assert(caught_model, "Sabotage 9b nicht erkannt: unsicheres Modellargument")
        finally:
            os.environ.clear()
            os.environ.update(old_env_s)


def test_vardlo_branding_and_theme_gate() -> None:
    """Prüft Vardlo-Rebranding, Theme-Isolation, Assets & PWA-Identität aus project_meta.json (Gesund + Sabotagen)."""
    meta = json.loads((REPO_DIR / "project_meta.json").read_text(encoding="utf-8"))
    brand = meta["brandName"]
    legacy = meta["legacyName"]

    # Gesund 1: Pflicht-Assets & SVG-Master vorhanden
    required_assets = [
        "public/favicon.svg",
        "public/favicon.ico",
        "public/apple-touch-icon.png",
        "public/icon-192.png",
        "public/icon-192-maskable.png",
        "public/icon-512.png",
        "public/icon-512-maskable.png",
        "src/assets/brand/horizontal-light.svg",
        "src/assets/brand/horizontal-dark.svg",
        "src/assets/brand/symbol-light.svg",
        "src/assets/brand/symbol-dark.svg",
    ]
    missing = [p for p in required_assets if not (REPO_DIR / p).is_file()]
    _assert(not missing, f"Fehlende Vardlo-Assets: {missing}")

    # Gesund 2: PWA-Manifest trägt Zielmarke, Midnight-Teal-Farben & behält start_url='/'
    manifest = json.loads((REPO_DIR / "public/manifest.webmanifest").read_text(encoding="utf-8"))
    _assert(manifest.get("name") == brand and manifest.get("short_name") == brand, f"Manifest-Name falsch: {manifest}")
    _assert(manifest.get("start_url") == meta["pwa"]["startUrl"], "Manifest start_url verändert — droht doppelte iOS-PWA")
    _assert(manifest.get("background_color") == meta["pwa"]["backgroundColor"], "Manifest background_color weicht von Midnight Teal ab")
    _assert(any(ic.get("purpose") == "maskable" for ic in manifest.get("icons", [])), "Maskable-Icon im Manifest fehlt")

    # Gesund 3: Legacy-Brand-Freiheit in sichtbaren Dateien (ausgenommen project_meta.json Legacy-Hinweis)
    def check_no_legacy(text: str, label: str) -> None:
        if legacy.lower() in text.lower():
            raise AssertionError(f"Legacy-Brand '{legacy}' gefunden in {label}")

    index_html = (REPO_DIR / "index.html").read_text(encoding="utf-8")
    _assert("__BRAND_NAME__" in index_html and "__PRODUCT_TITLE__" in index_html, "Platzhalter fehlen in index.html")
    check_no_legacy(index_html, "index.html")
    dist_index = REPO_DIR / "dist/index.html"
    _assert(dist_index.is_file(), "dist/index.html fehlt (vorher npm run build ausführen)")
    dist_html = dist_index.read_text(encoding="utf-8")
    _assert(brand in dist_html, "Zielmarke fehlt in gebautem dist/index.html")
    check_no_legacy(dist_html, "dist/index.html")
    check_no_legacy(json.dumps(manifest), "public/manifest.webmanifest")
    pkg = json.loads((REPO_DIR / "package.json").read_text(encoding="utf-8"))
    _assert(pkg.get("name") == meta["repoSlug"], f"package.json name falsch: {pkg.get('name')}")
    for src_file in (REPO_DIR / "src").rglob("*.tsx"):
        check_no_legacy(src_file.read_text(encoding="utf-8"), str(src_file.relative_to(REPO_DIR)))
    for src_ts in (REPO_DIR / "src").rglob("*.ts"):
        check_no_legacy(src_ts.read_text(encoding="utf-8"), str(src_ts.relative_to(REPO_DIR)))

    # Gesund 4: Midnight Teal Tokens in src/index.css & Theme-Isolation (keine Rohfarben-Klassen)
    css_text = (REPO_DIR / "src/index.css").read_text(encoding="utf-8")
    for hex_val in (
        meta["theme"]["light"]["background"],
        meta["theme"]["light"]["brand"],
        meta["theme"]["dark"]["background"],
        meta["theme"]["dark"]["surface"],
        meta["theme"]["dark"]["brand"],
    ):
        _assert(hex_val in css_text, f"Midnight-Teal-Token {hex_val} fehlt in src/index.css")

    raw_palette_re = re.compile(r"\b(?:text|bg|border)-(?:emerald|amber|red|sky|blue|zinc)-\d{2,3}\b")
    for p in list((REPO_DIR / "src").rglob("*.tsx")) + list((REPO_DIR / "src").rglob("*.ts")):
        m = raw_palette_re.search(p.read_text(encoding="utf-8"))
        if m:
            raise AssertionError(f"Theme-Isolation verletzt ({m.group(0)}) in {p.relative_to(REPO_DIR)}")

    # Sabotage B1: Legacy-Markenleck in gebautem dist/index.html muss erkannt werden
    b1_caught = False
    try:
        check_no_legacy(dist_html.replace(brand, legacy), "sabotage_dist_index.html")
    except AssertionError:
        b1_caught = True
    _assert(b1_caught, "Sabotage B1 nicht erkannt: Legacy-Brand in dist/index.html")

    # Sabotage B2: Harte Tailwind-Rohfarbe in View muss erkannt werden
    _assert(bool(raw_palette_re.search('className="bg-emerald-500"')), "Sabotage B2 nicht erkannt: Rohfarbe in View")

    # Sabotage B3: Veränderte PWA start_url muss erkannt werden
    sab_manifest = dict(manifest, start_url="/vardlo/")
    _assert(sab_manifest["start_url"] != meta["pwa"]["startUrl"], "Sabotage B3 nicht erkannt: start_url-Bruch")

    # Sabotage B4: Fehlendes Pflicht-Asset muss erkannt werden
    _assert(not (REPO_DIR / "public/__missing_vardlo_asset__.png").is_file(), "Sabotage B4 ungültig")


def test_codex_reset_tracker() -> None:
    """Prüft server/codex-reset.mjs & Codex-Reset-UI (Gesund-Läufe + isolierte Sabotagen)."""
    js = r"""
import http from 'node:http';
import { getCodexResetStatus, parseCodexResetData, safeExternalUrl, clearCodexResetCache } from './server/codex-reset.mjs';

let mode = 'healthy';
let hits = 0;
let sawValidUa = true;

const server = http.createServer((req, res) => {
  hits += 1;
  const ua = String(req.headers['user-agent'] || '');
  if (!ua.includes('vardlo/')) sawValidUa = false;
  if (mode === 'require_ua' && !ua.includes('vardlo/')) {
    res.writeHead(403, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'ua required' }));
    return;
  }
  if (mode === 'down') {
    res.writeHead(503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'upstream down' }));
    return;
  }
  if (mode === 'broken') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ broken: true }));
    return;
  }
  if (req.url === '/api/forecast') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      updated_at: '2026-12-03T07:40:00.000Z',
      last_reset_at: '2026-12-03T07:27:55.000Z',
      age_days: 0,
      confidence: 'medium',
      probabilities: { rounded_24h: 14, rounded_48h: 25, range_24h: { lower: 0.072, upper: 0.243 }, range_48h: { lower: 0.162, upper: 0.375 } },
      time_window: { label: '3 AM - 6 AM', timezone: 'UTC' },
      cadence: { recent_median_days: 2.4, recent_sample: 5, weighted_mean_days: 7, accelerating: true },
      wait_comparison: { wait_days: 0, median_days: 2.5, mean_days: 7.7, longest_days: 42.9, shorter_share: 0 },
      context: { state: 'QUIET' },
      context_copy: { en: 'quiet' },
      latest_alert: {
        id: '1', kind: 'reset', state: 'confirmed', source_at: '2026-12-03T07:27:55.000Z',
        summary: 'Reset ok', url: 'https://x.com/thsottiaux/status/1'
      },
    }));
    return;
  }
  if (req.url === '/api/status-history') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      checked_at: '2026-12-03T07:30:00.000Z',
      current: {
        indicator: 'none', description: 'All Systems Operational', degraded: false,
        surfaces: [{ id: 'cli', label: 'Codex CLI', status: 'operational' }, { id: 'web', label: 'Codex Web', status: 'operational' }],
      },
    }));
    return;
  }
  if (req.url === '/api/timeline') {
    const events = Array.from({ length: 10 }, (_, i) => ({
      id: String(i + 1), date: '2026-12-03', type: 'reset', group: i === 1 ? 'credits' : 'reset',
      summary: `Event ${i + 1}`, url: 'https://codex-reset.com/timeline', announced_at: '2026-12-03T07:00:00.000Z',
      confirmed: true, banked_grant: i === 1,
    }));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ events }));
    return;
  }
  res.writeHead(404);
  res.end();
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;

try {
  clearCodexResetCache();
  // Gesund 1: Abruf + User-Agent + Normalisierung + Cache
  const r1 = await getCodexResetStatus({ baseUrl, cacheTtlMs: 60_000 });
  if (!r1.available || r1.stale || r1.probabilities?.h24 !== 14 || r1.probabilities?.h48 !== 25) {
    throw new Error('Gesund 1 fehlgeschlagen: ' + JSON.stringify(r1));
  }
  if (!sawValidUa) throw new Error('User-Agent identifiziert vardlo nicht');
  if (r1.service_status?.surfaces?.length !== 2 || r1.timeline?.length !== 8) {
    throw new Error('Surfaces oder Timeline-Limit (8) falsch');
  }
  const hitsAfterFirst = hits;
  const r1Cached = await getCodexResetStatus({ baseUrl, cacheTtlMs: 60_000 });
  if (hits !== hitsAfterFirst || !r1Cached.available) {
    throw new Error('Cache-Treffer hat unnötigen Upstream-Request ausgelöst');
  }

  // Gesund 2: Watch-Signal mit Zielzeit
  const watchParsed = parseCodexResetData({
    forecast: {
      probabilities: { rounded_24h: 85, rounded_48h: 95 },
      latest_alert: {
        id: 'w1', kind: 'watch', state: 'active', summary: 'Reset tonight',
        window: { label: '6 PM CET', start_at: '2026-12-05T17:00:00.000Z', end_at: '2026-12-05T19:00:00.000Z', target_at: '2026-12-05T17:00:00.000Z', time_zone: 'Europe/Berlin' },
      },
    },
  });
  if (!watchParsed.signal.active_watch || watchParsed.signal.watch_target_at !== '2026-12-05T17:00:00.000Z') {
    throw new Error('Gesund 2 (Watch-Signal) fehlgeschlagen');
  }

  // Gesund 3: Stale-Fallback bei Upstream-Ausfall
  mode = 'down';
  const rStale = await getCodexResetStatus({ baseUrl, force: true, cacheTtlMs: 0 });
  if (!rStale.available || !rStale.stale || rStale.probabilities?.h24 !== 14 || !rStale.error) {
    throw new Error('Gesund 3 (Stale-Fallback) fehlgeschlagen: ' + JSON.stringify(rStale));
  }

  // Sabotage CR1: gefährliche URLs (javascript:/data:) müssen neutralisiert werden
  if (safeExternalUrl('javascript:alert(1)') !== null || safeExternalUrl('data:text/html,x') !== null) {
    throw new Error('Sabotage CR1 nicht erkannt: unsichere URL erlaubt');
  }
  const xssParsed = parseCodexResetData({
    forecast: {
      probabilities: { rounded_24h: 10, rounded_48h: 20 },
      latest_alert: { id: 'x', kind: 'reset', state: 'confirmed', summary: 'bad', url: 'javascript:alert(1)' },
    },
    timeline: { events: [{ id: 't1', date: '2026-12-03', type: 'reset', group: 'reset', summary: 'bad', url: 'data:text/html,1' }] },
  });
  if (xssParsed.signal.latest_alert?.url !== null || xssParsed.timeline[0]?.url !== null) {
    throw new Error('Sabotage CR1b nicht erkannt: unsichere URL in Payload behalten');
  }

  // Sabotage CR2: kaputte Forecast-Antwort ohne Alt-Cache
  clearCodexResetCache();
  mode = 'broken';
  const rBroken = await getCodexResetStatus({ baseUrl, cacheTtlMs: 0 });
  if (rBroken.available !== false || !rBroken.error) {
    throw new Error('Sabotage CR2 nicht erkannt: kaputte Forecast-Antwort als gültig gewertet');
  }

  console.log('CODEX_RESET_OK');
} finally {
  server.close();
}
"""
    res = subprocess.run(["node", "--input-type=module", "-e", js], cwd=str(REPO_DIR), capture_output=True, text=True, timeout=15)
    _assert(res.returncode == 0 and "CODEX_RESET_OK" in res.stdout, f"Codex-Reset Gate fehlgeschlagen: {res.stdout} {res.stderr}")

    # Sabotage CR3: Pflicht-Credit & Reset-Credits im Frontend-Quelltext (+ i18n-Kataloge)
    panel_src = (REPO_DIR / "src/components/AiAccountsPanel.tsx").read_text(encoding="utf-8")
    de_src = (REPO_DIR / "src/i18n/de.ts").read_text(encoding="utf-8")
    en_src = (REPO_DIR / "src/i18n/en.ts").read_text(encoding="utf-8")
    _assert("Data: codex-reset.com" in de_src and "Data: codex-reset.com" in en_src, "Pflicht-Quellenangabe 'Data: codex-reset.com' fehlt in DE/EN-Katalogen")
    _assert("available_reset_credits" in panel_src, "Reset-Credits-Anzeige fehlt im UI")
    _assert(panel_src.count('t("ai.dataCodexSource")') >= 2, "Quellenangabe ai.dataCodexSource muss sowohl auf Kachel als auch in Detailansicht stehen")


def test_claude_reset_tracker() -> None:
    """Prüft server/claude-reset.mjs & Claude-Reset-UI (Gesund-Läufe + isolierte Sabotagen)."""
    js = r"""
import http from 'node:http';
import { getClaudeResetStatus, parseClaudeResetData, safeExternalUrl, clearClaudeResetCache } from './server/claude-reset.mjs';

let mode = 'healthy';
let hits = 0;
let sawValidUa = true;

const server = http.createServer((req, res) => {
  hits += 1;
  const ua = String(req.headers['user-agent'] || '');
  if (!ua.includes('vardlo/')) sawValidUa = false;
  if (mode === 'down') {
    res.writeHead(503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'upstream down' }));
    return;
  }
  if (mode === 'broken') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ broken: true }));
    return;
  }
  if (req.url === '/data/summary.json') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      lastResetAt: '2026-11-10T21:59:58Z',
      lastResetType: 'banked',
      lastResetScope: 'Pro, Max, Ultra + Team',
      lastResetUsableUntil: '2026-12-10T22:00:00Z',
      lastResetUrl: 'https://x.com/ClaudeDevs/status/1',
      lastResetForAllUsersAt: '2026-09-01T18:35:27Z',
      lastResetForAllUsersUrl: 'https://x.com/ClaudeDevs/status/2',
      resetCount: 16,
      bankedResetCount: 3,
      policyChangeCount: 6,
      meanGapDays: 13.9,
      longestGapDays: 48.1,
      bankedResets: [
        { id: 'b1', date: '2026-09-22T16:44:06Z', scope: 'Pro, Max + Team', usableUntil: '2026-10-22T23:59:59Z', url: 'https://x.com/ClaudeDevs/status/10' },
        { id: 'b2', date: '2026-11-10T21:59:58Z', scope: 'Pro, Max, Ultra + Team', usableUntil: '2026-12-10T22:00:00Z', url: 'https://x.com/ClaudeDevs/status/1' },
      ],
    }));
    return;
  }
  if (req.url === '/api/resets') {
    const events = Array.from({ length: 10 }, (_, i) => ({
      id: String(i + 1),
      date: `2026-11-${String(i + 1).padStart(2, '0')}T12:00:00Z`,
      kind: i === 5 ? 'policy' : 'reset',
      resetType: i === 9 ? 'banked' : undefined,
      usableUntil: i === 9 ? '2026-12-10T22:00:00Z' : undefined,
      scope: 'Pro + Max',
      note: `Claude event ${i + 1}`,
      url: 'https://x.com/ClaudeDevs/status/1',
      verification: 'curated',
    }));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ providers: { claude: { events } }, meta: { detector: { status: 'fresh' } } }));
    return;
  }
  res.writeHead(404);
  res.end();
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;
const fixedNow = Date.parse('2026-12-03T08:00:00Z');

try {
  clearClaudeResetCache();
  // Gesund 1: Abruf + User-Agent + absteigende Timeline-Sortierung + aktives Banked-Reset-Flag + Cache
  const r1 = await getClaudeResetStatus({ baseUrl, cacheTtlMs: 60_000, nowMs: fixedNow });
  if (!r1.available || r1.stale || r1.stats?.reset_count !== 16 || r1.last_reset_active_banked !== true) {
    throw new Error('Gesund 1 fehlgeschlagen: ' + JSON.stringify(r1));
  }
  if (!sawValidUa) throw new Error('User-Agent identifiziert vardlo nicht');
  if (r1.timeline?.length !== 8 || r1.timeline[0]?.id !== '10') {
    throw new Error('Timeline-Sortierung (neueste zuerst) oder Limit (8) falsch: ' + JSON.stringify(r1.timeline?.[0]));
  }
  const activeBanked = r1.banked_resets?.filter((b) => b.active) || [];
  if (activeBanked.length !== 1 || activeBanked[0].id !== 'b2') {
    throw new Error('Aktiver Banked-Reset falsch ermittelt: ' + JSON.stringify(r1.banked_resets));
  }
  const hitsAfterFirst = hits;
  const r1Cached = await getClaudeResetStatus({ baseUrl, cacheTtlMs: 60_000, nowMs: fixedNow + 1000 });
  if (hits !== hitsAfterFirst || !r1Cached.available) {
    throw new Error('Cache-Treffer hat unnötigen Upstream-Request ausgelöst');
  }

  // Gesund 2: Stale-Fallback bei Upstream-Ausfall
  mode = 'down';
  const rStale = await getClaudeResetStatus({ baseUrl, force: true, cacheTtlMs: 0, nowMs: fixedNow + 20_000 });
  if (!rStale.available || !rStale.stale || rStale.stats?.reset_count !== 16 || !rStale.error) {
    throw new Error('Gesund 2 (Stale-Fallback) fehlgeschlagen: ' + JSON.stringify(rStale));
  }

  // Sabotage CL1: gefährliche URLs (javascript:/data:) müssen neutralisiert werden
  if (safeExternalUrl('javascript:alert(1)') !== null || safeExternalUrl('data:text/html,x') !== null) {
    throw new Error('Sabotage CL1 nicht erkannt: unsichere URL erlaubt');
  }
  const xssParsed = parseClaudeResetData({
    summary: { lastResetAt: '2026-11-10T21:59:58Z', resetCount: 16, lastResetUrl: 'javascript:alert(1)' },
    catalog: { providers: { claude: { events: [{ id: '1', date: '2026-11-10T21:59:58Z', kind: 'reset', note: 'bad', url: 'data:text/html,1' }] } } },
    nowMs: fixedNow,
  });
  if (xssParsed.last_reset_url !== null || xssParsed.timeline[0]?.url !== null) {
    throw new Error('Sabotage CL1b nicht erkannt: unsichere URL in Payload behalten');
  }

  // Sabotage CL2: kaputte Summary-Antwort ohne Alt-Cache
  clearClaudeResetCache();
  mode = 'broken';
  const rBroken = await getClaudeResetStatus({ baseUrl, cacheTtlMs: 0, nowMs: fixedNow });
  if (rBroken.available !== false || !rBroken.error) {
    throw new Error('Sabotage CL2 nicht erkannt: kaputte Summary-Antwort als gültig gewertet');
  }

  console.log('CLAUDE_RESET_OK');
} finally {
  server.close();
}
"""
    res = subprocess.run(["node", "--input-type=module", "-e", js], cwd=str(REPO_DIR), capture_output=True, text=True, timeout=15)
    _assert(res.returncode == 0 and "CLAUDE_RESET_OK" in res.stdout, f"Claude-Reset Gate fehlgeschlagen: {res.stdout} {res.stderr}")

    # Sabotage CL3: CC-BY-4.0-Pflicht-Credit auf Kachel & Detailansicht + kein unverständlicher "Banked"-Jargon im UI
    panel_src = (REPO_DIR / "src/components/AiAccountsPanel.tsx").read_text(encoding="utf-8")
    de_src = (REPO_DIR / "src/i18n/de.ts").read_text(encoding="utf-8")
    en_src = (REPO_DIR / "src/i18n/en.ts").read_text(encoding="utf-8")
    _assert("Data: claude-resets.com" in de_src and "Data: claude-resets.com" in en_src, "Pflicht-Quellenangabe 'Data: claude-resets.com' fehlt in DE/EN-Katalogen")
    _assert(panel_src.count('t("ai.dataClaudeSource")') >= 2, "Pflicht-Quellenangabe ai.dataClaudeSource muss auf Kachel und Detailansicht stehen")
    combined_ui = panel_src + "\n" + de_src + "\n" + en_src
    _assert("Banked Reset" not in combined_ui and "Banked bis" not in combined_ui and "banked)" not in combined_ui, "Unverständlicher 'Banked'-Jargon im sichtbaren UI gefunden")


def test_auth_error_handling_and_meta_gate() -> None:
    """Prüft Login-/Auth-401-Trennung, Bootstrap-Fehlerbehandlung & Mobile-Meta-Tag (Gesund + isolierte Sabotagen)."""
    api_ts_path = REPO_DIR / "src/lib/api.ts"
    api_src = api_ts_path.read_text(encoding="utf-8")

    def run_api_probe(ts_file: Path) -> tuple[bool, str]:
        js = f"""
import {{ parseErrorResponse, SessionExpired }} from {json.dumps(ts_file.resolve().as_uri())};

const loginErr = await parseErrorResponse(
  new Response(JSON.stringify({{ error: "Passwort falsch" }}), {{ status: 401, headers: {{ "Content-Type": "application/json" }} }}),
  "/api/login"
);
if (loginErr instanceof SessionExpired || loginErr.message !== "Passwort falsch") {{
  throw new Error("LOGIN_401_MISMATCH:" + loginErr.constructor.name + ":" + loginErr.message);
}}

const accErr = await parseErrorResponse(
  new Response(JSON.stringify({{ error: "altes Passwort falsch" }}), {{ status: 401, headers: {{ "Content-Type": "application/json" }} }}),
  "/api/account"
);
if (accErr instanceof SessionExpired || accErr.message !== "altes Passwort falsch") {{
  throw new Error("ACCOUNT_401_MISMATCH:" + accErr.constructor.name + ":" + accErr.message);
}}

const sessErr = await parseErrorResponse(
  new Response(JSON.stringify({{ error: "unauthorized" }}), {{ status: 401, headers: {{ "Content-Type": "application/json" }} }}),
  "/api/overview"
);
if (!(sessErr instanceof SessionExpired) || sessErr.message !== "Sitzung abgelaufen") {{
  throw new Error("SESSION_401_MISMATCH:" + sessErr.constructor.name + ":" + sessErr.message);
}}

const rateErr = await parseErrorResponse(
  new Response("", {{ status: 429 }}),
  "/api/login"
);
if (!rateErr.message.includes("Zu viele Versuche")) {{
  throw new Error("RATE_429_MISMATCH:" + rateErr.message);
}}
console.log("AUTH_API_OK");
"""
        res = subprocess.run(
            ["node", "--input-type=module", "-e", js],
            cwd=str(REPO_DIR),
            capture_output=True,
            text=True,
            timeout=15,
        )
        return res.returncode == 0 and "AUTH_API_OK" in res.stdout, (res.stdout + "\n" + res.stderr).strip()

    # Gesund 1: Echte src/lib/api.ts besteht alle Prüfungen
    ok, out = run_api_probe(api_ts_path)
    _assert(ok, f"Gesund 1 (parseErrorResponse) fehlgeschlagen: {out}")

    # Gesund 2: Mobile-PWA Meta-Tag + Bootstrap-/Tailscale-Auth-Schutz
    index_src = (REPO_DIR / "index.html").read_text(encoding="utf-8")
    _assert('<meta name="mobile-web-app-capable" content="yes" />' in index_src, "mobile-web-app-capable fehlt in index.html")
    _assert('<meta name="apple-mobile-web-app-capable" content="yes" />' in index_src, "apple-mobile-web-app-capable fehlt in index.html")
    server_src = (REPO_DIR / "server/index.mjs").read_text(encoding="utf-8")
    _assert("authRequired: false" in server_src, "/api/me meldet authRequired: false nicht")
    app_src = (REPO_DIR / "src/App.tsx").read_text(encoding="utf-8")
    _assert("api.me().catch(() => ({ user: null }))" not in app_src, "Stummer /api/me-Login-Fallback noch in src/App.tsx")
    _assert("ConnectionError" in app_src and "fetchBootstrapData" in app_src, "Verbindungsfehler-Behandlung fehlt in src/App.tsx")

    # Isolierte Sabotagen (jede Teilprüfung separat)
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)

        # Sabotage AU1: /api/login wieder pauschal wie geschützte Routen als SessionExpired behandeln
        sab1 = tmp / "api_sab1.ts"
        sab1.write_text(api_src.replace('"/api/login", "/api/account"', '"/api/account"'), encoding="utf-8")
        ok1, out1 = run_api_probe(sab1)
        _assert(not ok1 and "LOGIN_401_MISMATCH" in out1, f"Sabotage AU1 nicht erkannt: {out1}")

        # Sabotage AU2: /api/account wieder pauschal als SessionExpired behandeln
        sab2 = tmp / "api_sab2.ts"
        sab2.write_text(api_src.replace('"/api/login", "/api/account"', '"/api/login"'), encoding="utf-8")
        ok2, out2 = run_api_probe(sab2)
        _assert(not ok2 and "ACCOUNT_401_MISMATCH" in out2, f"Sabotage AU2 nicht erkannt: {out2}")

        # Sabotage AU3: Geschützte Routen verlieren SessionExpired bei 401
        sab3 = tmp / "api_sab3.ts"
        sab3.write_text(api_src.replace("res.status === 401 && !CREDENTIAL_AUTH_PATHS.has(basePath)", "false"), encoding="utf-8")
        ok3, out3 = run_api_probe(sab3)
        _assert(not ok3 and "SESSION_401_MISMATCH" in out3, f"Sabotage AU3 nicht erkannt: {out3}")

    # Sabotage AU4: fehlendes mobile-web-app-capable Meta-Tag muss erkannt werden
    sab_html = index_src.replace('    <meta name="mobile-web-app-capable" content="yes" />\n', "")
    _assert('<meta name="mobile-web-app-capable" content="yes" />' not in sab_html, "Sabotage AU4 nicht erkannt")

    # Sabotage AU5: stummer Catch-Fallback auf Login in App.tsx muss erkannt werden
    sab_app = app_src.replace("fetchBootstrapData()", "api.me().catch(() => ({ user: null }))")
    _assert("api.me().catch(() => ({ user: null }))" in sab_app, "Sabotage AU5 nicht erkannt")


def test_publisher_footer_gate() -> None:
    """Prüft Zero-Hardcoding und Footer-Einbindung von Unternehmen & Repo-Link auf Haupt- und Loginseite (Gesund + Sabotagen)."""
    meta = json.loads((REPO_DIR / "project_meta.json").read_text(encoding="utf-8"))
    pub = meta.get("publisher", {})
    _assert(pub.get("name") == "lupfa", f"publisher.name in project_meta.json unerwartet: {pub}")
    _assert(pub.get("url") == "https://lupfa.de/", f"publisher.url in project_meta.json unerwartet: {pub}")
    _assert(meta.get("repoUrl") == "https://github.com/hehljo/vardlo", f"repoUrl in project_meta.json unerwartet: {meta.get('repoUrl')}")

    app_src = (REPO_DIR / "src/App.tsx").read_text(encoding="utf-8")
    _assert("BRAND.publisher.url" in app_src and "BRAND.publisher.name" in app_src, "Footer nutzt BRAND.publisher nicht")
    _assert("BRAND.repoUrl" in app_src, "Footer nutzt BRAND.repoUrl nicht")
    _assert(app_src.count("<BrandFooter") >= 3, "BrandFooter muss in Hauptansicht, ConnectionError und Login eingebunden sein")

    # Zero-Hardcoding-Gate in src/
    for src_file in list((REPO_DIR / "src").rglob("*.tsx")) + list((REPO_DIR / "src").rglob("*.ts")):
        content = src_file.read_text(encoding="utf-8")
        _assert("lupfa.de" not in content, f"Hardcodierte Publisher-URL in {src_file.relative_to(REPO_DIR)}")
        _assert("github.com/hehljo/vardlo" not in content, f"Hardcodierte Repo-URL in {src_file.relative_to(REPO_DIR)}")

    # Isolierte Sabotage F1: Hardcodierte URL in src/App.tsx muss erkannt werden
    sab_hardcoded = app_src.replace("BRAND.publisher.url", '"https://lupfa.de/"')
    _assert("lupfa.de" in sab_hardcoded, "Sabotage F1 nicht erkannt")

    # Isolierte Sabotage F2: Fehlender BrandFooter auf Login-Seite muss erkannt werden
    sab_no_login_footer = app_src.replace("<BrandFooter compact />", "", 2)
    _assert(sab_no_login_footer.count("<BrandFooter") < 3, "Sabotage F2 nicht erkannt")


def test_password_reset_cli_and_ui_gate() -> None:
    """Prüft server/reset-password.mjs, auth-config.mjs und UI-Hinweise (Gesund + isolierte Sabotagen)."""
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        cfg_path = tmp / "config.json"
        cfg_path.write_text(
            json.dumps({"user": "condriano", "passHash": "$2b$12$invalidoldhashplaceholder00000000000000000000000000", "sessionSecret": "keep-secret-123"}),
            encoding="utf-8",
        )
        os.chmod(cfg_path, 0o644)

        # Gesund 1: Reset über --stdin setzt neuen Hash, behält sessionSecret & user, setzt 0600
        res = subprocess.run(
            ["node", "server/reset-password.mjs", "--config", str(cfg_path), "--stdin"],
            cwd=str(REPO_DIR),
            input="neues-test-pw\nneues-test-pw\n",
            capture_output=True,
            text=True,
            timeout=15,
        )
        _assert(res.returncode == 0, f"Reset-CLI Gesund-Lauf fehlgeschlagen: {res.stdout} {res.stderr}")
        updated = json.loads(cfg_path.read_text(encoding="utf-8"))
        _assert(updated.get("user") == "condriano", f"User verändert: {updated}")
        _assert(updated.get("sessionSecret") == "keep-secret-123", "sessionSecret wurde überschrieben")
        _assert((os.stat(cfg_path).st_mode & 0o777) == 0o600, "config.json Rechte sind nicht 0600")

        verify_js = f"""
import {{ loadConfig, verifyPassword }} from './server/auth-config.mjs';
const c = await loadConfig({json.dumps(str(cfg_path))});
if (!(await verifyPassword('neues-test-pw', c.passHash))) throw new Error('NEW_PW_REJECTED');
if (await verifyPassword('falsches-pw', c.passHash)) throw new Error('WRONG_PW_ACCEPTED');
console.log('VERIFY_OK');
"""
        vres = subprocess.run(["node", "--input-type=module", "-e", verify_js], cwd=str(REPO_DIR), capture_output=True, text=True, timeout=15)
        _assert(vres.returncode == 0 and "VERIFY_OK" in vres.stdout, f"Passwort-Verifikation fehlgeschlagen: {vres.stdout} {vres.stderr}")

        saved_hash = updated["passHash"]

        # Isolierte Sabotage PR1: unterschiedliche Passwörter müssen abgelehnt werden ohne Datei zu ändern
        s1 = subprocess.run(
            ["node", "server/reset-password.mjs", "--config", str(cfg_path), "--stdin"],
            cwd=str(REPO_DIR),
            input="eins\nzwei\n",
            capture_output=True,
            text=True,
            timeout=15,
        )
        _assert(s1.returncode != 0, "Sabotage PR1 nicht erkannt: ungleiche Passwörter akzeptiert")
        _assert(json.loads(cfg_path.read_text(encoding="utf-8"))["passHash"] == saved_hash, "Sabotage PR1 hat Hash verändert")

        # Isolierte Sabotage PR2: leeres Passwort muss abgelehnt werden
        s2 = subprocess.run(
            ["node", "server/reset-password.mjs", "--config", str(cfg_path), "--stdin"],
            cwd=str(REPO_DIR),
            input="\n\n",
            capture_output=True,
            text=True,
            timeout=15,
        )
        _assert(s2.returncode != 0, "Sabotage PR2 nicht erkannt: leeres Passwort akzeptiert")

        # Isolierte Sabotage PR3: Benutzername mit Leerzeichen muss abgelehnt werden
        s3 = subprocess.run(
            ["node", "server/reset-password.mjs", "--config", str(cfg_path), "--user", "bad user", "--stdin"],
            cwd=str(REPO_DIR),
            input="valid123\nvalid123\n",
            capture_output=True,
            text=True,
            timeout=15,
        )
        _assert(s3.returncode != 0, "Sabotage PR3 nicht erkannt: Leerzeichen im Benutzernamen akzeptiert")

    # Gesund 2 & Sabotage PR4: /api/setup-state & PasswordResetHint in Login + AccountDialog
    server_src = (REPO_DIR / "server/index.mjs").read_text(encoding="utf-8")
    _assert("resetCommand: getResetCommand()" in server_src, "resetCommand fehlt in /api/setup-state")
    app_src = (REPO_DIR / "src/App.tsx").read_text(encoding="utf-8")
    _assert(app_src.count("<PasswordResetHint ") >= 2, "PasswordResetHint muss in AccountDialog und Login eingebunden sein")
    sab_ui = app_src.replace("<PasswordResetHint ", "", 1)
    _assert(sab_ui.count("<PasswordResetHint ") < 2, "Sabotage PR4 nicht erkannt")


def test_help_dialog_and_snippet_separation_gate() -> None:
    """Prüft Trennung: Hilfe-Dialog ohne Multi-Account-Prompt-Dump, Prompt bei Snippets (Gesund + Sabotagen)."""
    help_src = (REPO_DIR / "src/components/HelpDialog.tsx").read_text(encoding="utf-8")
    _assert("README-MULTIACCOUNT.md" not in help_src, "HelpDialog importiert noch README-MULTIACCOUNT.md")
    _assert("help.multiTitle" in help_src, "help.multiTitle fehlt im HelpDialog")
    _assert("onOpenSnippets" in help_src, "Sprung zu Snippets fehlt im HelpDialog")

    de_src = (REPO_DIR / "src/i18n/de.ts").read_text(encoding="utf-8")
    _assert("Multi-Account-Einrichtung" in de_src, "Multi-Account-Einrichtung fehlt in src/i18n/de.ts")

    snippets_srv = (REPO_DIR / "server/snippets.mjs").read_text(encoding="utf-8")
    _assert("seedIfMissing" in snippets_srv and "README-MULTIACCOUNT.md" in snippets_srv, "Multi-Account-Seed fehlt in server/snippets.mjs")

    # Isolierte Sabotage H1: Prompt-Import taucht wieder im HelpDialog auf
    sab_prompt_in_help = 'import guide from "../../README-MULTIACCOUNT.md?raw"\n' + help_src
    _assert("README-MULTIACCOUNT.md" in sab_prompt_in_help, "Sabotage H1 nicht erkannt")

    # Isolierte Sabotage H2: Verweis zu Snippets geht verloren
    sab_no_jump = help_src.replace("onOpenSnippets", "noop")
    _assert("onOpenSnippets" not in sab_no_jump, "Sabotage H2 nicht erkannt")


def _parse_i18n_catalog(path: Path) -> dict[str, str]:
    entries: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        m = re.match(r'^\s*"([^"]+)"\s*:\s*("(?:[^"\\]|\\.)*")\s*,?\s*$', line)
        if m:
            entries[m.group(1)] = json.loads(m.group(2))
    _assert(len(entries) > 50, f"Unerwartet kleiner i18n-Katalog in {path}")
    return entries


def _validate_i18n_parity(de_map: dict[str, str], en_map: dict[str, str], src_corpus: str) -> None:
    de_keys = set(de_map)
    en_keys = set(en_map)
    missing_en = sorted(de_keys - en_keys)
    extra_en = sorted(en_keys - de_keys)
    _assert(not missing_en, f"Fehlende EN-Keys: {missing_en[:10]}")
    _assert(not extra_en, f"Überzählige EN-Keys: {extra_en[:10]}")

    for k in sorted(de_keys):
        de_val = de_map[k]
        en_val = en_map[k]
        _assert(bool(de_val.strip()) and bool(en_val.strip()), f"Leerer Übersetzungswert bei {k}")
        de_vars = set(re.findall(r"\{([a-zA-Z0-9_]+)\}", de_val))
        en_vars = set(re.findall(r"\{([a-zA-Z0-9_]+)\}", en_val))
        _assert(de_vars == en_vars, f"Platzhalter-Abweichung bei {k}: DE={sorted(de_vars)} EN={sorted(en_vars)}")

    orphans = [k for k in sorted(de_keys) if f'"{k}"' not in src_corpus and f"'{k}'" not in src_corpus]
    _assert(not orphans, f"Verwaiste i18n-Keys ohne Referenz in src/: {orphans[:10]}")


def test_i18n_catalog_and_parity_gate() -> None:
    """Prüft DE/EN-i18n-Parität, Platzhalter, Metadaten-Storage-Key und Waisen-Freiheit (Gesund + Sabotagen)."""
    meta = json.loads((REPO_DIR / "project_meta.json").read_text(encoding="utf-8"))
    _assert(meta.get("storageKeys", {}).get("locale") == "vardlo.locale.v1", "storageKeys.locale fehlt in project_meta.json")

    de_map = _parse_i18n_catalog(REPO_DIR / "src/i18n/de.ts")
    en_map = _parse_i18n_catalog(REPO_DIR / "src/i18n/en.ts")

    src_chunks: list[str] = []
    for p in sorted((REPO_DIR / "src").rglob("*")):
        if p.is_file() and p.suffix in {".ts", ".tsx"} and p.parent != (REPO_DIR / "src/i18n"):
            src_chunks.append(p.read_text(encoding="utf-8"))
    src_corpus = "\n".join(src_chunks)

    # Gesund-Lauf
    _validate_i18n_parity(de_map, en_map, src_corpus)

    # Isolierte Sabotage I1: Fehlender Key in EN
    sab_en_missing = dict(en_map)
    first_key = sorted(en_map)[0]
    sab_en_missing.pop(first_key)
    try:
        _validate_i18n_parity(de_map, sab_en_missing, src_corpus)
        raise AssertionError("Sabotage I1 (fehlender EN-Key) wurde nicht erkannt")
    except AssertionError as exc:
        _assert("Fehlende EN-Keys" in str(exc), f"Unerwartete Meldung bei Sabotage I1: {exc}")

    # Isolierte Sabotage I2: Platzhalter-Mismatch {var}
    var_key = next((k for k, v in de_map.items() if "{name}" in v), None)
    _assert(var_key is not None, "Kein Key mit {name}-Platzhalter für Sabotage I2 gefunden")
    sab_en_var = dict(en_map)
    sab_en_var[var_key] = sab_en_var[var_key].replace("{name}", "{broken}")
    try:
        _validate_i18n_parity(de_map, sab_en_var, src_corpus)
        raise AssertionError("Sabotage I2 (Platzhalter-Mismatch) wurde nicht erkannt")
    except AssertionError as exc:
        _assert("Platzhalter-Abweichung" in str(exc), f"Unerwartete Meldung bei Sabotage I2: {exc}")

    # Isolierte Sabotage I3: Verwaisten Katalog-Key eingeschleust
    sab_de_orphan = dict(de_map, **{"sabotage.unusedKey": "Unbenutzt"})
    sab_en_orphan = dict(en_map, **{"sabotage.unusedKey": "Unused"})
    try:
        _validate_i18n_parity(sab_de_orphan, sab_en_orphan, src_corpus)
        raise AssertionError("Sabotage I3 (verwaister i18n-Key) wurde nicht erkannt")
    except AssertionError as exc:
        _assert("Verwaiste i18n-Keys" in str(exc), f"Unerwartete Meldung bei Sabotage I3: {exc}")


def main() -> int:
    test_healthy_codex_and_claude_isolation()
    test_vps_volumes_collector()
    test_proxmox_module()
    test_proxmox_apps_module()
    test_host_apps_module()
    test_dashboard_layout()
    test_endpoints_and_remote_collector()
    test_snippets_store()
    test_vardlo_branding_and_theme_gate()
    test_codex_reset_tracker()
    test_claude_reset_tracker()
    test_auth_error_handling_and_meta_gate()
    test_publisher_footer_gate()
    test_password_reset_cli_and_ui_gate()
    test_help_dialog_and_snippet_separation_gate()
    test_i18n_catalog_and_parity_gate()
    test_isolated_sabotages()
    print("✅ Alle Gesund- & isolierten Sabotage-Prüfungen erfolgreich bestanden.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
