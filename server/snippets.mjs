// Persistenter Snippet-Manager in .data/snippets.json (0600).
// Speichert einfache Code- oder Befehls-Snippets (Titel + Inhalt) zum
// schnellen Kopieren, Umbenennen, Bearbeiten und Löschen.

import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { randomBytes } from "node:crypto"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = join(__dirname, "..")
const DEFAULT_SNIPPETS_PATH = join(ROOT_DIR, ".data", "snippets.json")
const MULTIACCOUNT_GUIDE_PATH = join(ROOT_DIR, "README-MULTIACCOUNT.md")
export const MULTIACCOUNT_SNIPPET_TITLE = "Multi-Account-Einrichtung (Windows, macOS & Linux) — KI-Prompt"

const ID_RE = /^[A-Za-z0-9_-]{4,40}$/
const MAX_SNIPPETS = 200
const MAX_TITLE_LEN = 120
const MAX_CODE_LEN = 16000

function validateTitle(raw) {
  const title = String(raw ?? "").trim()
  if (!title) throw new Error("Titel darf nicht leer sein")
  if (title.length > MAX_TITLE_LEN) throw new Error(`Titel darf maximal ${MAX_TITLE_LEN} Zeichen lang sein`)
  return title
}

function validateCode(raw) {
  const code = String(raw ?? "")
  if (!code.trim()) throw new Error("Snippet-Inhalt darf nicht leer sein")
  if (code.length > MAX_CODE_LEN) throw new Error(`Snippet darf maximal ${MAX_CODE_LEN} Zeichen lang sein`)
  return code
}

function validateId(raw) {
  const id = String(raw ?? "").trim()
  if (!ID_RE.test(id)) throw new Error("Ungültige Snippet-ID")
  return id
}

async function readAll(filePath = DEFAULT_SNIPPETS_PATH) {
  try {
    const data = JSON.parse(await readFile(filePath, "utf8"))
    if (!Array.isArray(data)) return []
    return data.filter(
      (s) => s && typeof s === "object" && ID_RE.test(String(s.id || "")) && typeof s.title === "string" && typeof s.code === "string"
    )
  } catch {
    return []
  }
}

async function writeAll(items, filePath = DEFAULT_SNIPPETS_PATH) {
  await mkdir(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify(items, null, 2), { mode: 0o600 })
  await rename(tmp, filePath)
}

export async function listSnippets(filePath = DEFAULT_SNIPPETS_PATH) {
  return readAll(filePath)
}

export async function createSnippet({ title, code }, filePath = DEFAULT_SNIPPETS_PATH) {
  const items = await readAll(filePath)
  if (items.length >= MAX_SNIPPETS) {
    throw new Error(`Maximal ${MAX_SNIPPETS} Snippets erlaubt`)
  }
  const now = new Date().toISOString()
  const entry = {
    id: randomBytes(6).toString("hex"),
    title: validateTitle(title),
    code: validateCode(code),
    updatedAt: now,
  }
  const next = [entry, ...items]
  await writeAll(next, filePath)
  return entry
}

export async function updateSnippet(id, patch, filePath = DEFAULT_SNIPPETS_PATH) {
  const targetId = validateId(id)
  const items = await readAll(filePath)
  const idx = items.findIndex((s) => s.id === targetId)
  if (idx < 0) throw new Error("Snippet nicht gefunden")
  const cur = items[idx]
  const nextTitle = patch?.title !== undefined ? validateTitle(patch.title) : cur.title
  const nextCode = patch?.code !== undefined ? validateCode(patch.code) : cur.code
  const updated = {
    ...cur,
    title: nextTitle,
    code: nextCode,
    updatedAt: new Date().toISOString(),
  }
  items[idx] = updated
  await writeAll(items, filePath)
  return updated
}

export async function deleteSnippet(id, filePath = DEFAULT_SNIPPETS_PATH) {
  const targetId = validateId(id)
  const items = await readAll(filePath)
  const next = items.filter((s) => s.id !== targetId)
  if (next.length === items.length) throw new Error("Snippet nicht gefunden")
  await writeAll(next, filePath)
  return { ok: true, id: targetId }
}

// Legt beim allerersten Start (wenn noch keine Snippets-Datei existiert) das
// Multi-Account-Einrichtungs-Prompt als Standard-Snippet an.
export async function seedIfMissing(filePath = DEFAULT_SNIPPETS_PATH) {
  try {
    await readFile(filePath, "utf8")
    return false
  } catch {
    const code = await readFile(MULTIACCOUNT_GUIDE_PATH, "utf8").catch(() => "")
    if (!code.trim()) return false
    await createSnippet({ title: MULTIACCOUNT_SNIPPET_TITLE, code }, filePath)
    return true
  }
}
