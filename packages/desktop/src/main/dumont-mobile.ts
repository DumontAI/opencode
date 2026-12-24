import { execFile, spawn } from "node:child_process"
import * as nodeFs from "node:fs"
import { homedir } from "node:os"
import { promisify } from "node:util"
import { delimiter, join } from "node:path"
import { DUMONT_CONFIG_DIR } from "./dumont-env"
import { dumontInstalled } from "./dumont-password"

/**
 * Start the Dumont Code mobile bridge for a Desktop-only user.
 *
 * Mirrors `dumont_mobile_autostart` in bin/dumont-code: the bridge is started
 * detached with `--parent-pid <this process>`, and stops by itself when that pid
 * dies (config/mobile/bridge.mjs polls `processAlive(parentPid)` every 3 s with
 * `process.kill(pid, 0)`). Exposure stays the person's decision: a running bridge
 * reaches nothing until a session is exposed with /mobile.
 *
 * Opt out with DUMONT_CODE_NO_MOBILE=1.
 */

type Logger = { log: (message: string, data?: unknown) => void }

export type BridgeInput = {
  installed: boolean
  bridgeFile: string
  bridgeExists: boolean
  optOut: boolean
  /** Args of the pid in the pid file when that pid is alive, else null. */
  runningArgs: string | null
  nodePath: string | null
  enginePath: string | null
  parentPid: number
  configDir: string
  logFile: string
  env: Record<string, string | undefined>
}

export type BridgeDecision =
  | { action: "skip"; reason: "not-installed" | "opted-out" | "no-bridge" | "already-running" | "no-runtime" }
  | { action: "start"; command: string; args: string[]; env: Record<string, string>; logFile: string }

export function decideBridgeAutostart(input: BridgeInput): BridgeDecision {
  if (!input.installed) return { action: "skip", reason: "not-installed" }
  if (!input.bridgeExists) return { action: "skip", reason: "no-bridge" }
  if (input.optOut) return { action: "skip", reason: "opted-out" }
  if (input.runningArgs !== null && input.runningArgs.includes("bridge.mjs")) {
    return { action: "skip", reason: "already-running" }
  }
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(input.env)) {
    // ELECTRON_RUN_AS_NODE and friends would change how node / the engine behave.
    if (value !== undefined && !key.startsWith("ELECTRON_")) env[key] = value
  }
  env.DUMONT_CODE_CONFIG_DIR = input.configDir
  const tail = [input.bridgeFile, "--parent-pid", String(input.parentPid)]
  if (input.nodePath) return { action: "start", command: input.nodePath, args: tail, env, logFile: input.logFile }
  if (input.enginePath) {
    env.BUN_BE_BUN = "1"
    return { action: "start", command: input.enginePath, args: tail, env, logFile: input.logFile }
  }
  return { action: "skip", reason: "no-runtime" }
}

export function findOnPath(
  name: string,
  pathVar: string | undefined,
  isExecutable: (file: string) => boolean = (file) => {
    try {
      nodeFs.accessSync(file, nodeFs.constants.X_OK)
      return nodeFs.statSync(file).isFile()
    } catch {
      return false
    }
  },
): string | null {
  for (const dir of (pathVar ?? "").split(delimiter)) {
    if (!dir) continue
    const candidate = join(dir, name)
    if (isExecutable(candidate)) return candidate
  }
  return null
}

export type StartDeps = {
  fs?: Pick<typeof nodeFs, "existsSync" | "statSync" | "readFileSync" | "openSync" | "closeSync" | "accessSync">
  env?: Record<string, string | undefined>
  home?: string
  parentPid?: number
  psArgs?: (pid: number) => string | Promise<string>
  isAlive?: (pid: number) => boolean
  launch?: (decision: Extract<BridgeDecision, { action: "start" }>, fd: number) => void
  logger?: Logger
}

const execFileAsync = promisify(execFile)

async function defaultPsArgs(pid: number): Promise<string> {
  const { stdout } = await execFileAsync("ps", ["-p", String(pid), "-o", "args="], { encoding: "utf8", timeout: 3000 })
  return stdout.trim()
}

function defaultAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return typeof error === "object" && !!error && (error as { code?: string }).code === "EPERM"
  }
}

function defaultLaunch(decision: Extract<BridgeDecision, { action: "start" }>, fd: number) {
  const child = spawn(decision.command, decision.args, {
    env: decision.env,
    detached: true,
    stdio: ["ignore", fd, fd],
  })
  child.on("error", () => {})
  child.unref()
}

/** Never throws: any failure is one log line. Returns the decision for tests and logs. */
export async function startMobileBridge(deps: StartDeps = {}): Promise<BridgeDecision | null> {
  const logger = deps.logger
  try {
    const fs = deps.fs ?? nodeFs
    const env = deps.env ?? process.env
    const home = deps.home ?? homedir()
    const configDir = deps.home ? join(home, ".config", "dumont-code") : DUMONT_CONFIG_DIR
    const bridgeFile = join(configDir, "mobile", "bridge.mjs")
    const pidFile = join(configDir, ".mobile-bridge.pid")
    const logFile = join(configDir, ".mobile.log")

    let runningArgs: string | null = null
    if (fs.existsSync(pidFile)) {
      const pid = Number.parseInt(fs.readFileSync(pidFile, "utf8").split("\n")[0].trim(), 10)
      if (Number.isInteger(pid) && pid > 0 && (deps.isAlive ?? defaultAlive)(pid)) {
        // A failing or timed-out ps counts as "not running".
        runningArgs = await Promise.resolve((deps.psArgs ?? defaultPsArgs)(pid)).catch(() => "")
      }
    }

    const engine = join(home, ".local", "share", "dumont-code", "bin", "opencode")
    const decision = decideBridgeAutostart({
      installed: dumontInstalled(fs, configDir),
      bridgeFile,
      bridgeExists: fs.existsSync(bridgeFile),
      optOut: !!env.DUMONT_CODE_NO_MOBILE,
      runningArgs,
      nodePath: findOnPath("node", env.PATH),
      enginePath: fs.existsSync(engine) ? engine : null,
      parentPid: deps.parentPid ?? process.pid,
      configDir,
      logFile,
      env,
    })

    if (decision.action === "skip") {
      if (decision.reason === "no-runtime") logger?.log("[dumont] mobile bridge not started: no node and no Dumont engine found")
      else logger?.log("[dumont] mobile bridge not started", { reason: decision.reason })
      return decision
    }
    const fd = fs.openSync(decision.logFile, "a")
    try {
      ;(deps.launch ?? defaultLaunch)(decision, fd)
    } finally {
      fs.closeSync(fd)
    }
    logger?.log("[dumont] mobile bridge started", { runtime: decision.command === join(home, ".local", "share", "dumont-code", "bin", "opencode") ? "engine" : "node" })
    return decision
  } catch (error) {
    logger?.log("[dumont] could not start the mobile bridge", { error: String(error) })
    return null
  }
}
