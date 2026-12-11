// Ported from DumontAI/dumont-code scripts/ship-progress-test.mjs, plus the "which part feeds the bar" cases.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { ABANDONO_MS, barraDe, duracao, ehFerramentaShip, estadoAgora, FINAL_MS, lerResultado, linhas, SILENCIO_MS, ultimoShip } from "./ship-progress"

const running: any = {
  status: "running", kind: "ship", proof_id: "p1", elapsed_s: 192, phase: "deploy",
  progress: { step: 2, steps: 6, label: "Deploy", pct: 40, eta_s: 290, phases: [{ name: "queued", status: "done", ms: 4000 }, { name: "deploy", status: "running", ms: 9000 }] },
}

describe("ship-progress logic", () => {
  test("a running result with progress gives the bar state", () => {
    expect(barraDe(running)).toEqual({ situacao: "andamento", rotulo: "Deploy", pct: 40, decorrido_s: 192, eta_s: 290, etapa: "2/6" })
    const l = linhas(barraDe(running)!, 80)
    expect(l.topo).toBe("ship: Deploy (2/6)")
    expect(l.base).toMatch(/^█+░+ 40% · 3m12s · ETA 4m50s$/)
  })

  test("without eta_s the bar has no ETA", () => {
    const { eta_s, ...progress } = running.progress
    const b = barraDe({ ...running, progress })!
    expect("eta_s" in b).toBe(false)
    expect(linhas(b, 80).base).not.toMatch(/ETA/)
  })

  test("a running result from an old broker (no progress) shows phase and elapsed only", () => {
    const b = barraDe({ status: "running", kind: "ship", elapsed_s: 75, phase: "health" })!
    expect(b).toEqual({ situacao: "andamento", rotulo: "Health check", decorrido_s: 75 })
    expect(linhas(b, 80).base).toBe("1m15s")
    expect(barraDe({ status: "running", elapsed_s: 3, phase: "running" })!.rotulo).toBe("Running")
  })

  test("a malformed progress falls back to phase and elapsed", () => {
    const b = barraDe({ status: "running", elapsed_s: 5, phase: "deploy", progress: { label: 7 } as any })!
    expect(b.pct).toBeUndefined()
    expect(b.rotulo).toBe("Deploy")
  })

  test("done ends the work, error is an error, anything else draws nothing", () => {
    expect(barraDe({ status: "done", accepted: true })!.situacao).toBe("concluido")
    const e = barraDe({ error: { code: "STAGING_MOVED", message: "staging moved" } })!
    expect(e.situacao).toBe("erro")
    expect(linhas(e, 80).base).toBe("STAGING_MOVED: staging moved")
    expect(barraDe({ sandbox: "x", sha: "y" })).toBeUndefined()
    expect(barraDe(undefined)).toBeUndefined()
  })

  test("a final result goes away after FINAL_MS; a running one stays", () => {
    const done = { status: "done" }
    expect(estadoAgora(done, 1000, 1000 + FINAL_MS - 1)).toBeTruthy()
    expect(estadoAgora(done, 1000, 1000 + FINAL_MS + 1)).toBeUndefined()
    expect(estadoAgora(running, 1000, 1000 + 10 * FINAL_MS)).toBeTruthy()
  })

  test("done with a red proof is a failure naming the suite, never green", () => {
    const b = barraDe({ status: "done", signature: "x", proof: { suites: [{ name: "full", status: "passed" }, { name: "e2e", status: "failed" }, { name: "build", status: "skipped" }] } })!
    expect(b.situacao).toBe("erro")
    expect(b.rotulo).toBe("proof failed: e2e, build")
    expect(linhas(b, 80).base).toBe("proof failed: e2e, build")
    expect(barraDe({ status: "done", proof: { suites: [{ name: "full", status: "passed" }] } })!.situacao).toBe("concluido")
  })

  test("done with an error or a refused ship is a failure", () => {
    expect(barraDe({ status: "done", error: { code: "POST_DEPLOY_FAILED", message: "rolled back" } })!.situacao).toBe("erro")
    expect(barraDe({ status: "done", accepted: false })!.situacao).toBe("erro")
    expect(barraDe({ status: "done", accepted: true, deployed: true, merged: true })!.situacao).toBe("concluido")
  })

  test("between two calls elapsed advances and the ETA shrinks by the time since the result", () => {
    const b = estadoAgora(running, 10_000, 10_000 + 7_000)!
    expect(b.decorrido_s).toBe(199)
    expect(b.eta_s).toBe(283)
    expect(b.pct).toBe(40)
    expect(estadoAgora(running, 10_000, 10_000)!.decorrido_s).toBe(192)
    const longo = estadoAgora({ ...running, progress: { ...running.progress, eta_s: 5 } }, 0, 30_000)!
    expect(longo.eta_s).toBe(0)
    expect("eta_s" in estadoAgora({ ...running, progress: { ...running.progress, eta_s: undefined } }, 0, 5_000)!).toBe(false)
  })

  test("a result without its time of arrival does not advance the clock", () => {
    expect(estadoAgora(running, undefined, 999_999)!.decorrido_s).toBe(192)
  })

  test("a running result with no answer for over 90 s says the broker is silent; much later it is dropped", () => {
    expect(estadoAgora(running, 0, SILENCIO_MS)!.situacao).toBe("andamento")
    const mudo = estadoAgora(running, 0, SILENCIO_MS + 5_000)!
    expect(mudo.situacao).toBe("semresposta")
    expect(mudo.rotulo).toBe("no answer from the broker for 95 s")
    expect(linhas(mudo, 80).topo).toMatch(/no answer from the broker for 95 s/)
    expect(estadoAgora(running, 0, ABANDONO_MS + 1)).toBeUndefined()
  })

  test("the MCP result text is parsed, also with text around the JSON", () => {
    expect(lerResultado(JSON.stringify(running))!.progress!.label).toBe("Deploy")
    expect(lerResultado(`result:\n${JSON.stringify(running)}\n`)!.status).toBe("running")
    expect(lerResultado("not json")).toBeUndefined()
    expect(lerResultado(undefined)).toBeUndefined()
  })

  test("only proof.run and ship.staging feed the bar", () => {
    for (const ok of ["ship_proof_run", "ship_ship_staging"]) expect(ehFerramentaShip(ok)).toBe(true)
    for (const no of ["ship_ship_prepare", "ship_evidence_get", "bash", "progresso"]) expect(ehFerramentaShip(no)).toBe(false)
  })

  test("durations", () => {
    expect([duracao(9), duracao(61), duracao(3725)]).toEqual(["9s", "1m01s", "1h02m"])
  })
})

const tool = (id: string, name: string, state: object) => ({ id, type: "tool", tool: name, state })
const done = (o: object) => ({ status: "completed", output: JSON.stringify(o), time: { start: 1, end: 5000 } })

describe("which part feeds the bar", () => {
  const parts: Record<string, any[]> = {
    m1: [tool("a", "ship_proof_run", done({ status: "running", elapsed_s: 1 }))],
    m2: [tool("b", "ship_ship_staging", done({ status: "running", elapsed_s: 50, progress: running.progress })), { id: "t", type: "text" }],
    m3: [tool("c", "bash", done({ status: "done" })), tool("d", "ship_ship_prepare", done({ status: "done" }))],
  }
  const msgs = [{ id: "m1" }, { id: "m2" }, { id: "m3" }]

  test("only the last ship tool part counts; other tools are ignored", () => {
    const r = ultimoShip(msgs, (id) => parts[id], new Map(), 0)!
    expect(r.resultado!.elapsed_s).toBe(50)
    expect(r.chegouEm).toBe(5000)
  })

  test("no ship part: nothing", () => {
    expect(ultimoShip([{ id: "m3" }], (id) => parts[id], new Map(), 0)).toBeUndefined()
  })

  test("a call in flight keeps the previous result; an error part shows the error", () => {
    const p: Record<string, any[]> = { x: [tool("e", "ship_proof_run", { status: "running" })], ...parts }
    const r = ultimoShip([{ id: "x" }, ...msgs], (id) => p[id], new Map(), 0)!
    expect(r.resultado!.elapsed_s).toBe(50)
    const err = ultimoShip([{ id: "y" }], () => [tool("f", "ship_proof_run", { status: "error", error: "boom" })], new Map(), 7)!
    expect(err.resultado!.error!.message).toBe("boom")
    expect(err.chegouEm).toBe(7)
  })
})

describe("hook", () => {
  test("the composer region renders the bar", () => {
    const src = readFileSync(new URL("../pages/session/composer/session-composer-region.tsx", import.meta.url), "utf8")
    expect(src).toMatch(/<ShipProgressBar\s*\/>/)
    expect(src).toContain('from "@/dumont/ship-progress-bar"')
  })

  test("the bar sits above the todo dock, outside the lifted prompt block (which would pull it over the dock)", () => {
    const src = readFileSync(new URL("../pages/session/composer/session-composer-region.tsx", import.meta.url), "utf8")
    const bar = src.indexOf("<ShipProgressBar />")
    expect(bar).toBeGreaterThan(src.indexOf("<Show when={controller.showComposer()}>"))
    expect(bar).toBeLessThan(src.indexOf("<SessionTodoDock"))
    expect(bar).toBeLessThan(src.indexOf("controller.lift()"))
  })
})
