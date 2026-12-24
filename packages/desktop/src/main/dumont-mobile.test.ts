import { expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type BridgeInput, decideBridgeAutostart, findOnPath, startMobileBridge } from "./dumont-mobile"

const base: BridgeInput = {
  installed: true,
  bridgeFile: "/c/mobile/bridge.mjs",
  bridgeExists: true,
  optOut: false,
  runningArgs: null,
  nodePath: "/usr/bin/node",
  enginePath: "/e/opencode",
  parentPid: 42,
  configDir: "/c",
  logFile: "/c/.mobile.log",
  env: { PATH: "/usr/bin", HOME: "/h" },
}

test("starts with node and the parent pid", () => {
  const d = decideBridgeAutostart(base)
  expect(d).toMatchObject({ action: "start", command: "/usr/bin/node", args: ["/c/mobile/bridge.mjs", "--parent-pid", "42"] })
  if (d.action === "start") {
    expect(d.env.DUMONT_CODE_CONFIG_DIR).toBe("/c")
    expect(d.env.BUN_BE_BUN).toBeUndefined()
    expect(d.env.PATH).toBe("/usr/bin")
  }
})

test("no node: the Dumont engine runs it as bun", () => {
  const d = decideBridgeAutostart({ ...base, nodePath: null })
  expect(d).toMatchObject({ action: "start", command: "/e/opencode" })
  if (d.action === "start") expect(d.env.BUN_BE_BUN).toBe("1")
})

test("skip reasons", () => {
  expect(decideBridgeAutostart({ ...base, installed: false })).toEqual({ action: "skip", reason: "not-installed" })
  expect(decideBridgeAutostart({ ...base, bridgeExists: false })).toEqual({ action: "skip", reason: "no-bridge" })
  expect(decideBridgeAutostart({ ...base, optOut: true })).toEqual({ action: "skip", reason: "opted-out" })
  expect(decideBridgeAutostart({ ...base, runningArgs: "node /c/mobile/bridge.mjs --parent-pid 1" })).toEqual({
    action: "skip",
    reason: "already-running",
  })
  expect(decideBridgeAutostart({ ...base, nodePath: null, enginePath: null })).toEqual({ action: "skip", reason: "no-runtime" })
})

test("a live pid that is not the bridge (pid reuse) does not block the start", () => {
  expect(decideBridgeAutostart({ ...base, runningArgs: "/usr/bin/vim notes.txt" }).action).toBe("start")
  expect(decideBridgeAutostart({ ...base, runningArgs: "" }).action).toBe("start")
})

test("findOnPath picks the first executable match", () => {
  const ok = new Set(["/b/node"])
  expect(findOnPath("node", "/a::/b:/c", (f) => ok.has(f))).toBe("/b/node")
  expect(findOnPath("node", "/a", () => false)).toBeNull()
  expect(findOnPath("node", undefined, () => true)).toBeNull()
})

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "dumont-mobile-"))
  const cfg = join(home, ".config", "dumont-code")
  mkdirSync(join(cfg, "mobile"), { recursive: true })
  writeFileSync(join(cfg, "mobile", "bridge.mjs"), "")
  // A fake `node` on PATH, so the tests do not depend on the machine having one.
  const bin = join(home, "bin")
  mkdirSync(bin)
  writeFileSync(join(bin, "node"), "#!/bin/sh\n")
  chmodSync(join(bin, "node"), 0o755)
  return { home, cfg, bin }
}

test("startMobileBridge wires paths, launches once and logs to .mobile.log", async () => {
  const { home, cfg, bin } = fixture()
  try {
    const launched: unknown[] = []
    const d = await startMobileBridge({
      home,
      env: { PATH: bin },
      parentPid: 7,
      launch: (decision) => launched.push(decision),
    })
    expect(d?.action).toBe("start")
    expect(launched).toHaveLength(1)
    expect((launched[0] as { logFile: string }).logFile).toBe(join(cfg, ".mobile.log"))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("startMobileBridge skips when the pid file points at a live bridge, and when opted out", async () => {
  const { home, cfg, bin } = fixture()
  try {
    writeFileSync(join(cfg, ".mobile-bridge.pid"), "123\n")
    const launch = () => {
      throw new Error("must not launch")
    }
    const running = await startMobileBridge({ home, env: { PATH: "/usr/bin" }, isAlive: () => true, psArgs: () => "node x/bridge.mjs", launch })
    expect(running).toEqual({ action: "skip", reason: "already-running" })
    const dead = await startMobileBridge({ home, env: { PATH: bin }, isAlive: () => false, launch: () => {} })
    expect(dead?.action).toBe("start")
    expect(await startMobileBridge({ home, env: { DUMONT_CODE_NO_MOBILE: "1" }, launch })).toEqual({ action: "skip", reason: "opted-out" })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("startMobileBridge never rejects", async () => {
  const lines: string[] = []
  const d = await startMobileBridge({
    home: "/nonexistent-home",
    logger: { log: (m) => lines.push(m) },
    fs: {
      existsSync: () => {
        throw new Error("boom")
      },
    } as never,
  })
  expect(d).toBeNull()
  expect(lines).toEqual(["[dumont] could not start the mobile bridge"])
})

test("the bridge env drops ELECTRON_* in both runtimes", () => {
  const env = { PATH: "/usr/bin", ELECTRON_RUN_AS_NODE: "1", ELECTRON_FOO: "x" }
  for (const nodePath of ["/usr/bin/node", null]) {
    const d = decideBridgeAutostart({ ...base, nodePath, env })
    if (d.action !== "start") throw new Error("expected start")
    expect(d.env.PATH).toBe("/usr/bin")
    expect(Object.keys(d.env).filter((k) => k.startsWith("ELECTRON_"))).toEqual([])
  }
})

test("a ps that rejects is treated as not running and the call resolves", async () => {
  const { home, bin } = fixture()
  try {
    writeFileSync(join(home, ".config", "dumont-code", ".mobile-bridge.pid"), "123\n")
    const d = await startMobileBridge({
      home,
      env: { PATH: bin },
      isAlive: () => true,
      psArgs: () => Promise.reject(new Error("timed out")),
      launch: () => {},
    })
    expect(d?.action).toBe("start")
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
