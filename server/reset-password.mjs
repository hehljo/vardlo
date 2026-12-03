#!/usr/bin/env node
// CLI zum sicheren Zurücksetzen des Vardlo-Passworts per SSH.
// Schreibt atomar mit Rechten 0600 und behält sessionSecret, damit
// bestehende Sitzungen nicht invalidiert werden.

import { CONF_PATH, getBrandName, resetStoredPassword } from "./auth-config.mjs"

function parseArgs(argv) {
  const out = { stdin: false, help: false, user: null, confPath: CONF_PATH }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === "--stdin") out.stdin = true
    else if (a === "-h" || a === "--help") out.help = true
    else if (a === "--user" && argv[i + 1] != null) {
      out.user = argv[++i]
    } else if (a === "--config" && argv[i + 1] != null) {
      out.confPath = argv[++i]
    } else {
      throw new Error(`Unbekanntes Argument: ${a}`)
    }
  }
  return out
}

function readHidden(prompt) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin
    const stdout = process.stdout
    stdout.write(prompt)
    if (!stdin.isTTY) {
      reject(new Error("Kein interaktives Terminal — --stdin verwenden"))
      return
    }
    const wasRaw = Boolean(stdin.isRaw)
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding("utf8")

    let buf = ""
    const cleanup = () => {
      stdin.removeListener("data", onData)
      try {
        stdin.setRawMode(wasRaw)
      } catch {
        // Ignorieren, falls Stream bereits geschlossen
      }
      stdin.pause()
    }

    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\u0003") {
          cleanup()
          stdout.write("\n")
          reject(new Error("Abgebrochen"))
          return
        }
        if (ch === "\r" || ch === "\n") {
          cleanup()
          stdout.write("\n")
          resolve(buf)
          return
        }
        if (ch === "\u007f" || ch === "\b") {
          const chars = Array.from(buf)
          if (chars.length > 0) {
            chars.pop()
            buf = chars.join("")
          }
          continue
        }
        if (ch >= " ") buf += ch
      }
    }

    stdin.on("data", onData)
  })
}

async function readStdinLines() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  const raw = Buffer.concat(chunks.map((c) => (typeof c === "string" ? Buffer.from(c) : c))).toString("utf8")
  const lines = raw.replace(/\r\n/g, "\n").split("\n")
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop()
  return lines
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log(
      [
        `${getBrandName()} Passwort zurücksetzen (SSH/CLI):`,
        "  node server/reset-password.mjs [--user <name>] [--stdin]",
        "",
        "Ohne --stdin wird das Passwort verdeckt am Terminal abgefragt.",
      ].join("\n")
    )
    return
  }

  let pass = ""
  if (args.stdin || !process.stdin.isTTY) {
    const lines = await readStdinLines()
    if (lines.length === 0 || !lines[0]) throw new Error("Passwort darf nicht leer sein")
    if (lines.length >= 2 && lines[1] !== lines[0]) throw new Error("Die Passwörter stimmen nicht überein")
    pass = lines[0]
  } else {
    const p1 = await readHidden("Neues Passwort: ")
    if (!p1) throw new Error("Passwort darf nicht leer sein")
    const p2 = await readHidden("Neues Passwort wiederholen: ")
    if (p1 !== p2) throw new Error("Die Passwörter stimmen nicht überein")
    pass = p1
  }

  const res = await resetStoredPassword({ pass, user: args.user, confPath: args.confPath })
  console.log(`Passwort für "${res.user}" aktualisiert (${res.confPath}).`)
  console.log("Hinweis: Gilt sofort ohne Neustart; bei aktiver 429-Sperre ggf. 'systemctl restart serverwacht' ausführen.")
}

main().catch((err) => {
  console.error(`Fehler: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
