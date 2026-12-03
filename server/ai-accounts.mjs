// Optionales Addon für KI-Konten (Antigravity, Claude Code, Codex CLI).
// Delegiert an ai-accounts/ai_usage.py, damit CLI (`ai-usage`) und Web-UI
// exakt dieselbe Discovery-, Usage- und Config-Logik nutzen.

import { execFile, spawn } from "node:child_process"
import { promisify } from "node:util"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { readFile } from "node:fs/promises"
import { randomBytes } from "node:crypto"
import { getCodexResetStatus } from "./codex-reset.mjs"
import { getClaudeResetStatus } from "./claude-reset.mjs"

const run = promisify(execFile)
const __dirname = dirname(fileURLToPath(import.meta.url))
const AI_USAGE_SCRIPT = join(__dirname, "..", "ai-accounts", "ai_usage.py")
const CLAUDE_PTY_SCRIPT = join(__dirname, "..", "ai-accounts", "claude_oauth_pty.py")
const PYTHON_BIN = process.env.AI_ACCOUNTS_PYTHON || "python3"
const DEFAULT_CFG_PATH = process.env.AI_ACCOUNTS_CONFIG || "/root/.config/ai-accounts/config.json"

const claudeOAuthJobs = new Map()

export function isAiAddonLockedOff() {
  return String(process.env.ENABLE_AI_ACCOUNTS || "").toLowerCase() === "false"
}

async function execAiUsage(args, { stdinText = null, timeout = 25000 } = {}) {
  if (stdinText == null) {
    const { stdout } = await run(PYTHON_BIN, [AI_USAGE_SCRIPT, ...args], {
      timeout,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, HOME: process.env.HOME || "/root" },
    })
    return JSON.parse(stdout)
  }

  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON_BIN, [AI_USAGE_SCRIPT, ...args], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, HOME: process.env.HOME || "/root" },
    })
    let out = ""
    let err = ""
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      reject(new Error("Zeitüberschreitung bei ai-usage"))
    }, timeout)
    child.stdout.on("data", (d) => { out += d.toString() })
    child.stderr.on("data", (d) => { err += d.toString() })
    child.on("error", (e) => { clearTimeout(timer); reject(e) })
    child.on("close", (code) => {
      clearTimeout(timer)
      if (code !== 0) {
        try {
          const parsed = JSON.parse(err || out)
          if (parsed?.error) return reject(new Error(parsed.error))
        } catch (parseErr) {
          // Fehlerausgabe war kein JSON; Rohtext von stderr/stdout wird weiter unten verwendet.
          void parseErr
        }
        return reject(new Error((err || out || `Exit ${code}`).trim().slice(0, 200)))
      }
      try {
        resolve(JSON.parse(out))
      } catch (e) {
        reject(new Error(`Ungültige JSON-Antwort von ai-usage: ${e.message}`))
      }
    })
    child.stdin.write(stdinText)
    child.stdin.end()
  })
}

export async function getAddonState() {
  if (isAiAddonLockedOff()) {
    return { enabled: false, lockedOff: true }
  }
  try {
    const raw = JSON.parse(await readFile(DEFAULT_CFG_PATH, "utf8"))
    return { enabled: raw?.addon_enabled !== false, lockedOff: false }
  } catch {
    return { enabled: true, lockedOff: false }
  }
}

export async function getAiStatus({ force = false } = {}) {
  const state = await getAddonState()
  if (!state.enabled) {
    return { enabled: false, lockedOff: state.lockedOff, tools: { agy: [], claude: [], codex: [] }, recommendations: {}, sessions: [] }
  }
  const args = ["status", "--json"]
  if (force) args.push("--force")
  const [data, codexReset, claudeReset] = await Promise.all([
    execAiUsage(args, { timeout: 30000 }),
    getCodexResetStatus({ force }),
    getClaudeResetStatus({ force }),
  ])
  return { enabled: true, lockedOff: false, ...data, codex_reset: codexReset, claude_reset: claudeReset }
}

export async function updateAiConfig(patch) {
  if (isAiAddonLockedOff()) throw new Error("KI-Konten-Addon ist über .env (ENABLE_AI_ACCOUNTS=false) gesperrt")
  const res = await execAiUsage(["config-set", "--json", JSON.stringify(patch || {})])
  return res
}

export async function createAiProfile({ tool, name, ...rest }) {
  if (isAiAddonLockedOff()) throw new Error("KI-Konten-Addon ist deaktiviert")
  const args = ["profile-create", "--tool", String(tool || ""), "--name", String(name || "")]
  if (Object.keys(rest).length > 0) {
    args.push("--json", JSON.stringify(rest))
  }
  return execAiUsage(args)
}

export async function updateAiProfile(tool, name, patch) {
  if (isAiAddonLockedOff()) throw new Error("KI-Konten-Addon ist deaktiviert")
  return execAiUsage([
    "profile-update",
    "--tool", String(tool || ""),
    "--name", String(name || ""),
    "--json", JSON.stringify(patch || {}),
  ])
}

export async function startCodexDeviceAuth(name) {
  if (isAiAddonLockedOff()) throw new Error("KI-Konten-Addon ist deaktiviert")
  return execAiUsage(["codex-device-start", "--name", String(name || "")])
}

export async function pollCodexDeviceAuth(jobId) {
  if (isAiAddonLockedOff()) throw new Error("KI-Konten-Addon ist deaktiviert")
  return execAiUsage(["codex-device-poll", "--job", String(jobId || "")])
}

export async function importAiCredentials({ tool, name, secret }) {
  if (isAiAddonLockedOff()) throw new Error("KI-Konten-Addon ist deaktiviert")
  if (typeof secret !== "string" || !secret.trim()) throw new Error("Zugangsdaten fehlen")
  return execAiUsage(
    ["auth-import", "--tool", String(tool || ""), "--name", String(name || "")],
    { stdinText: secret }
  )
}

function cleanupClaudeJob(jobId) {
  const job = claudeOAuthJobs.get(jobId)
  if (!job) return
  claudeOAuthJobs.delete(jobId)
  clearTimeout(job.timer)
  if (!job.child.killed) job.child.kill("SIGTERM")
}

export async function startClaudeOAuth(name) {
  if (isAiAddonLockedOff()) throw new Error("KI-Konten-Addon ist deaktiviert")
  if (claudeOAuthJobs.size >= 5) {
    const oldest = claudeOAuthJobs.keys().next().value
    if (oldest) cleanupClaudeJob(oldest)
  }
  const profName = String(name || "").trim()
  if (!profName) throw new Error("Profilname fehlt")

  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON_BIN, [CLAUDE_PTY_SCRIPT, "--name", profName], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, HOME: process.env.HOME || "/root" },
    })
    const jobId = randomBytes(8).toString("hex")
    let buf = ""
    let errBuf = ""
    let settled = false

    const startupTimer = setTimeout(() => {
      if (!settled) {
        settled = true
        child.kill("SIGKILL")
        reject(new Error("Zeitüberschreitung beim Start von Claude OAuth"))
      }
    }, 22000)

    const ttlTimer = setTimeout(() => cleanupClaudeJob(jobId), 10 * 60 * 1000)

    const job = { child, timer: ttlTimer, name: profName, buf: "" }

    child.stderr.on("data", (d) => { errBuf += d.toString() })
    child.stdout.on("data", (d) => {
      const chunk = d.toString()
      if (!settled) {
        buf += chunk
        const idx = buf.indexOf("\n")
        if (idx === -1) return
        const firstLine = buf.slice(0, idx).trim()
        const rest = buf.slice(idx + 1)
        clearTimeout(startupTimer)
        settled = true
        try {
          const parsed = JSON.parse(firstLine)
          if (!parsed?.ok || !parsed.auth_url) {
            cleanupClaudeJob(jobId)
            return reject(new Error(parsed?.error || "Keine Claude OAuth-URL erhalten"))
          }
          job.buf = rest
          claudeOAuthJobs.set(jobId, job)
          resolve({ ok: true, job_id: jobId, name: profName, auth_url: parsed.auth_url })
        } catch (e) {
          cleanupClaudeJob(jobId)
          reject(new Error(`Claude OAuth Antwort ungültig: ${e.message}`))
        }
        return
      }
      job.buf += chunk
    })

    child.on("error", (e) => {
      clearTimeout(startupTimer)
      cleanupClaudeJob(jobId)
      if (!settled) {
        settled = true
        reject(e)
      }
    })

    child.on("close", (code) => {
      clearTimeout(startupTimer)
      if (!settled) {
        settled = true
        cleanupClaudeJob(jobId)
        reject(new Error((errBuf || buf || `Claude OAuth beendet (Exit ${code})`).trim().slice(-200)))
      }
    })
  })
}

export async function submitClaudeOAuthCode(jobId, code) {
  if (isAiAddonLockedOff()) throw new Error("KI-Konten-Addon ist deaktiviert")
  const job = claudeOAuthJobs.get(String(jobId || ""))
  if (!job) throw new Error("Claude-OAuth-Job abgelaufen oder nicht gefunden — bitte neu starten")
  const trimmed = String(code || "").trim()
  if (!trimmed) throw new Error("Bestätigungscode fehlt")

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanupClaudeJob(jobId)
      reject(new Error("Zeitüberschreitung beim Abschließen des Claude-Logins"))
    }, 30000)

    const checkBuf = () => {
      const idx = job.buf.indexOf("\n")
      if (idx === -1) return false
      const line = job.buf.slice(0, idx).trim()
      clearTimeout(timer)
      cleanupClaudeJob(jobId)
      try {
        const parsed = JSON.parse(line)
        if (!parsed?.ok) return reject(new Error(parsed?.error || "Claude-Login fehlgeschlagen"))
        resolve(parsed)
      } catch (e) {
        reject(new Error(`Ungültige Antwort: ${e.message}`))
      }
      return true
    }

    if (checkBuf()) return

    const onData = () => {
      if (checkBuf()) {
        job.child.stdout.off("data", onData)
        job.child.off("close", onClose)
      }
    }
    const onClose = () => {
      if (!checkBuf()) {
        clearTimeout(timer)
        cleanupClaudeJob(jobId)
        reject(new Error("Claude-Login-Prozess unerwartet beendet"))
      }
    }
    job.child.stdout.on("data", onData)
    job.child.on("close", onClose)
    job.child.stdin.write(JSON.stringify({ code: trimmed }) + "\n")
    job.child.stdin.end()
  })
}

export async function startHerdrSession({ tool, name, cwd, model, effort, workspaceId }) {
  if (isAiAddonLockedOff()) throw new Error("KI-Konten-Addon ist deaktiviert")
  const args = [
    "session-start",
    "--tool", String(tool || ""),
    "--name", String(name || ""),
  ]
  if (cwd) args.push("--cwd", String(cwd))
  if (model) args.push("--model", String(model))
  if (effort) args.push("--effort", String(effort))
  if (workspaceId) args.push("--workspace", String(workspaceId))
  return execAiUsage(args)
}
