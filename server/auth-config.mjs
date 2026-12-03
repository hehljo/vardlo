import bcrypt from "bcryptjs"
import { randomBytes } from "node:crypto"
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = dirname(fileURLToPath(import.meta.url))

export const ROOT_DIR = join(__dirname, "..")
export const DEFAULT_USER = "admin"
export const CONF_DIR = join(ROOT_DIR, ".data")
export const CONF_PATH = join(CONF_DIR, "config.json")
export const BCRYPT_ROUNDS = 12

export function getBrandName(rootDir = ROOT_DIR) {
  const meta = JSON.parse(readFileSync(join(rootDir, "project_meta.json"), "utf8"))
  return String(meta.brandName || "App")
}

export function getResetCommand(rootDir = ROOT_DIR) {
  return `node ${join(rootDir, "server", "reset-password.mjs")}`
}

export async function loadConfig(confPath = CONF_PATH) {
  try {
    return JSON.parse(await readFile(confPath, "utf8"))
  } catch {
    return null
  }
}

export async function saveConfig(cfg, confPath = CONF_PATH) {
  const dir = dirname(confPath)
  await mkdir(dir, { recursive: true })
  const tmp = join(dir, `.config.${process.pid}.${Date.now()}.tmp`)
  await writeFile(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 })
  await chmod(tmp, 0o600)
  await rename(tmp, confPath)
}

export async function loadOrCreateSecret(confPath = CONF_PATH) {
  const c = (await loadConfig(confPath)) || {}
  if (c.sessionSecret) return c.sessionSecret
  const secret = randomBytes(32).toString("hex")
  await saveConfig({ ...c, sessionSecret: secret }, confPath)
  return secret
}

export async function hashPassword(pass) {
  return bcrypt.hash(String(pass), BCRYPT_ROUNDS)
}

export async function verifyPassword(pass, hash) {
  if (!hash) return false
  return bcrypt.compare(String(pass || ""), hash)
}

// Aktualisiert das Passwort (und optional den Anzeigenamen), ohne
// sessionSecret oder andere Felder in config.json zu verwerfen.
export async function resetStoredPassword({ pass, user, confPath = CONF_PATH }) {
  const plain = String(pass ?? "")
  if (!plain) throw new Error("Passwort darf nicht leer sein")

  let nextUser = null
  if (user != null && String(user).trim() !== "") {
    nextUser = String(user).trim()
    if (/\s/.test(nextUser)) throw new Error("Benutzername darf keine Leerzeichen enthalten")
  }

  const existing = (await loadConfig(confPath)) || {}
  const sessionSecret = existing.sessionSecret || randomBytes(32).toString("hex")
  const finalUser = nextUser || existing.user || DEFAULT_USER
  const passHash = await hashPassword(plain)

  await saveConfig(
    {
      ...existing,
      user: finalUser,
      passHash,
      sessionSecret,
    },
    confPath
  )

  return { user: finalUser, confPath }
}
