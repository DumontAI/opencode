import { randomBytes, randomUUID } from "node:crypto"
import * as nodeFs from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { DUMONT_CONFIG_DIR } from "./dumont-env"

/**
 * The server password, shared with the Dumont Code mobile bridge.
 *
 * The bridge proxies to each engine using the password in
 * `~/.config/dumont/opencode-server-password` (see config/mobile/bridge.mjs in
 * DumontAI/dumont-code). The terminal shim keeps that file in step with the
 * engine it launches (`dumont_ensure_server_password` in bin/dumont-code). The
 * desktop used a fresh random UUID per launch, so the bridge got a 401 from
 * every Desktop session. This mirrors the shim: environment first, then the
 * file, else generate one and persist it.
 *
 * Any failure falls back to a random per-launch password, which is what the app
 * did before, and logs one line. The value is never logged.
 */

type Logger = { log: (message: string, data?: unknown) => void }

export type PasswordFs = Pick<typeof nodeFs, "existsSync" | "statSync" | "readFileSync" | "mkdirSync" | "openSync" | "writeSync" | "closeSync">

export type PasswordDeps = {
  fs?: PasswordFs
  env?: Record<string, string | undefined>
  /** Home directory; the password file lives in `<home>/.config/dumont`. */
  home?: string
  /** Dumont config dir; its existence is what "Dumont is installed" means. */
  configDir?: string
  generate?: () => string
  fallback?: () => string
  logger?: Logger
}

export function passwordFilePath(home: string = homedir()): string {
  return join(home, ".config", "dumont", "opencode-server-password")
}

export function dumontInstalled(fs: Pick<PasswordFs, "existsSync" | "statSync"> = nodeFs, configDir: string = DUMONT_CONFIG_DIR): boolean {
  try {
    return fs.existsSync(configDir) && fs.statSync(configDir).isDirectory()
  } catch {
    return false
  }
}

/** 64 hex chars, same class as the shim's `openssl rand -hex 32`. */
export function generatePassword(): string {
  return randomBytes(32).toString("hex")
}

function readFirstLine(fs: PasswordFs, file: string): string {
  try {
    return fs.readFileSync(file, "utf8").split("\n")[0].replace(/[\r\n]/g, "").trim()
  } catch {
    return ""
  }
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : undefined
}

function writeNew(fs: PasswordFs, file: string, value: string, flag: "wx" | "w") {
  const fd = fs.openSync(file, flag, 0o600)
  try {
    fs.writeSync(fd, `${value}\n`)
  } finally {
    fs.closeSync(fd)
  }
}

export function resolveServerPassword(deps: PasswordDeps = {}): string {
  const fs = deps.fs ?? nodeFs
  const env = deps.env ?? process.env
  const home = deps.home ?? homedir()
  const fallback = deps.fallback ?? randomUUID
  const generate = deps.generate ?? generatePassword
  const logger = deps.logger

  if (!dumontInstalled(fs, deps.configDir ?? join(home, ".config", "dumont-code"))) return fallback()

  try {
    const fromEnv = env.OPENCODE_SERVER_PASSWORD
    if (fromEnv) return fromEnv

    const file = passwordFilePath(home)
    const existing = readFirstLine(fs, file)
    if (existing) return existing

    const value = generate()
    if (!value) throw new Error("no password generated")
    // Directory 0700 only when we create it; an existing one is left alone.
    fs.mkdirSync(join(home, ".config", "dumont"), { recursive: true, mode: 0o700 })
    try {
      writeNew(fs, file, value, "wx")
      return value
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error
    }
    // Lost a race (or the file is empty): use what the winner wrote.
    const raced = readFirstLine(fs, file)
    if (raced) return raced
    // Present but blank, nothing to clobber: same as the shim, which rewrites it.
    writeNew(fs, file, value, "w")
    return value
  } catch (error) {
    logger?.log("[dumont] could not share the server password with the mobile bridge, using a per-launch one", {
      error: errorCode(error) ?? "failed",
    })
    return fallback()
  }
}
