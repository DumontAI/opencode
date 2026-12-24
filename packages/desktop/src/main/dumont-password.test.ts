import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { passwordFilePath, resolveServerPassword } from "./dumont-password"

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "dumont-pw-"))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

const installed = () => mkdirSync(join(home, ".config", "dumont-code"), { recursive: true })
const opts = (env: Record<string, string> = {}) => ({ home, env, fallback: () => "FALLBACK" })

test("not installed: a random per-launch password, nothing written", () => {
  expect(resolveServerPassword(opts({ OPENCODE_SERVER_PASSWORD: "x" }))).toBe("FALLBACK")
  expect(() => statSync(join(home, ".config", "dumont"))).toThrow()
})

test("the environment wins over the file", () => {
  installed()
  mkdirSync(join(home, ".config", "dumont"), { recursive: true })
  writeFileSync(passwordFilePath(home), "from-file\n")
  expect(resolveServerPassword(opts({ OPENCODE_SERVER_PASSWORD: "from-env" }))).toBe("from-env")
})

test("the file wins over generating, first line only, CR/LF trimmed", () => {
  installed()
  mkdirSync(join(home, ".config", "dumont"), { recursive: true })
  writeFileSync(passwordFilePath(home), "from-file\r\nsecond line\n")
  expect(resolveServerPassword(opts())).toBe("from-file")
})

test("generates, writes 0600 with the returned value, reuses it on the next call", () => {
  installed()
  const first = resolveServerPassword(opts())
  expect(first).toMatch(/^[0-9a-f]{64}$/)
  const file = passwordFilePath(home)
  expect(readFileSync(file, "utf8")).toBe(`${first}\n`)
  expect(statSync(file).mode & 0o777).toBe(0o600)
  expect(statSync(join(home, ".config", "dumont")).mode & 0o777).toBe(0o700)
  expect(resolveServerPassword(opts())).toBe(first)
})

test("a blank file is rewritten, like the shim", () => {
  installed()
  mkdirSync(join(home, ".config", "dumont"), { recursive: true })
  writeFileSync(passwordFilePath(home), "\n")
  const value = resolveServerPassword(opts())
  expect(value).toMatch(/^[0-9a-f]{64}$/)
  expect(readFileSync(passwordFilePath(home), "utf8")).toBe(`${value}\n`)
})

test("a writer that wins the race is respected", () => {
  installed()
  const dir = join(home, ".config", "dumont")
  const value = resolveServerPassword({
    ...opts(),
    generate: () => {
      // The other process creates the file between our read and our write.
      mkdirSync(dir, { recursive: true })
      writeFileSync(passwordFilePath(home), "winner\n")
      return "loser"
    },
  })
  expect(value).toBe("winner")
})

test("an unusable path falls back and logs one line without the value", () => {
  installed()
  // ~/.config/dumont is a file, so neither read nor mkdir can work.
  writeFileSync(join(home, ".config", "dumont"), "not a dir")
  const lines: string[] = []
  const value = resolveServerPassword({ ...opts(), logger: { log: (m, d) => lines.push(m + JSON.stringify(d)) } })
  expect(value).toBe("FALLBACK")
  expect(lines).toHaveLength(1)
  expect(lines[0]).not.toContain("FALLBACK")
})
