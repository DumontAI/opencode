// Dumont-only (see dumont/README.md, "Ship progress bar"): copy of mods/ship-progress/lib.ts in DumontAI/dumont-code, same rules.
// Keep behaviour identical to the TUI mod. Must survive upstream bumps.


export type Fase = { name: string; status: string; ms: number }
export type Progresso = { step: number; steps: number; label: string; pct: number; eta_s?: number; phases: Fase[] }
export type Resultado = {
  status?: string
  phase?: string
  elapsed_s?: number
  kind?: string
  progress?: Progresso
  error?: { code?: string; message?: string }
  [key: string]: unknown
}
export type Barra = {
  situacao: "andamento" | "concluido" | "erro" | "semresposta"
  rotulo: string
  /** 0..100; undefined when the broker is old and sends no progress. */
  pct?: number
  decorrido_s?: number
  eta_s?: number
  /** "2/4" when the broker says the step. */
  etapa?: string
}

/** The ship MCP tools as the engine names them: `<server>_<tool>` with dots turned into underscores. */
export function ehFerramentaShip(tool: string): boolean {
  return /^ship[._](proof[._]run|ship[._]staging)$/.test(tool)
}

/** The MCP result text is JSON (structuredContent as text), possibly with text around it. */
export function lerResultado(saida: unknown): Resultado | undefined {
  if (saida && typeof saida === "object") return saida as Resultado
  if (typeof saida !== "string") return undefined
  const texto = saida.trim()
  const candidatos = [texto]
  const ini = texto.indexOf("{")
  const fim = texto.lastIndexOf("}")
  if (ini > 0 && fim > ini) candidatos.push(texto.slice(ini, fim + 1))
  for (const c of candidatos) {
    try {
      const v = JSON.parse(c)
      if (v && typeof v === "object" && !Array.isArray(v)) return v as Resultado
    } catch {
      // try the next candidate
    }
  }
  return undefined
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined)
const FASES: Record<string, string> = {
  running: "Running", queued: "Queue and checks", deploy: "Deploy", health: "Health check",
  post_deploy: "Post-deploy tests", status: "Status ship-proof", push: "Push to staging", merge: "PR merge",
}

function falhasDaProva(r: Resultado): string[] {
  const suites = (r.proof as { suites?: unknown } | undefined)?.suites
  if (!Array.isArray(suites)) return []
  return suites
    .filter((x) => x && typeof x === "object" && (x as { status?: unknown }).status !== "passed")
    .map((x) => String((x as { name?: unknown }).name ?? "?"))
}

function progressoValido(p: unknown): Progresso | undefined {
  const o = p as Partial<Progresso> | undefined
  if (!o || typeof o !== "object" || typeof o.label !== "string") return undefined
  if (num(o.step) === undefined || num(o.steps) === undefined || num(o.pct) === undefined) return undefined
  return o as Progresso
}

/** The bar for one result; undefined when the result says nothing about a ship in course or its end. */
export function barraDe(r: Resultado | undefined): Barra | undefined {
  if (!r) return undefined
  if (r.error) {
    return { situacao: "erro", rotulo: [r.error.code, r.error.message].filter(Boolean).join(": ") || "erro" }
  }
  if (r.status === "done") {
    // `done` only says the call ended: a red proof or a refused ship is still a failure.
    const falhas = falhasDaProva(r)
    if (falhas.length > 0) return { situacao: "erro", rotulo: `proof failed: ${falhas.join(", ")}` }
    if (r.accepted === false) return { situacao: "erro", rotulo: "ship not completed" }
    return { situacao: "concluido", rotulo: "done", pct: 100 }
  }
  if (r.status !== "running") return undefined
  const decorrido_s = num(r.elapsed_s)
  const p = progressoValido(r.progress)
  if (!p) {
    // Old broker: only the phase and the elapsed time.
    const fase = typeof r.phase === "string" ? (FASES[r.phase] ?? r.phase) : "Running"
    return { situacao: "andamento", rotulo: fase, ...(decorrido_s !== undefined ? { decorrido_s } : {}) }
  }
  const eta = num(p.eta_s)
  return {
    situacao: "andamento", rotulo: p.label, pct: Math.max(0, Math.min(100, Math.round(p.pct))),
    ...(decorrido_s !== undefined ? { decorrido_s } : {}), ...(eta !== undefined ? { eta_s: eta } : {}),
    ...(p.step > 0 ? { etapa: `${p.step}/${p.steps}` } : {}),
  }
}

export function duracao(s: number): string {
  const t = Math.max(0, Math.round(s))
  const h = Math.floor(t / 3600)
  const m = Math.floor((t % 3600) / 60)
  const seg = t % 60
  if (h > 0) return `${h}h${String(m).padStart(2, "0")}m`
  if (m > 0) return `${m}m${String(seg).padStart(2, "0")}s`
  return `${seg}s`
}

export function barraTexto(p: number, largura: number): string {
  const cheio = Math.round((Math.max(0, Math.min(100, p)) / 100) * largura)
  return "█".repeat(cheio) + "░".repeat(largura - cheio)
}

/** The two lines of the bar. */
export function linhas(b: Barra, largura: number): { topo: string; base: string } {
  if (b.situacao === "erro") return { topo: "ship: falhou", base: b.rotulo }
  if (b.situacao === "semresposta") return { topo: `ship: ${b.rotulo}`, base: "waiting for the agent's next call" }
  const topo = b.situacao === "concluido" ? "ship: done" : `ship: ${b.rotulo}${b.etapa ? ` (${b.etapa})` : ""}`
  const tempo = [
    b.decorrido_s !== undefined ? duracao(b.decorrido_s) : undefined,
    b.eta_s !== undefined ? `ETA ${duracao(b.eta_s)}` : undefined,
  ].filter(Boolean)
  if (b.pct === undefined) return { topo, base: tempo.join(" · ") || "in progress" }
  const barra = barraTexto(b.pct, Math.max(8, Math.min(20, Math.floor(largura / 4))))
  return { topo, base: [`${barra} ${b.pct}%`, ...tempo].join(" · ") }
}

/** A result that ended is shown for this long, then the bar goes away. */
export const FINAL_MS = 8_000
/** A `running` result with no newer answer after this long: the bar says the broker is silent instead of drawing live. */
export const SILENCIO_MS = 90_000
/** A silent bar older than this is dropped (an abandoned ship must not leave it on screen forever). */
export const ABANDONO_MS = 30 * 60_000

/**
 * What to draw at `agora` (ms), from the last ship tool result and when it arrived (`chegouEm`, ms).
 * Between two calls the clock moves locally: elapsed grows and the ETA shrinks by the time since the result.
 * undefined = nothing to draw.
 */
export function estadoAgora(r: Resultado | undefined, chegouEm: number | undefined, agora: number): Barra | undefined {
  const b = barraDe(r)
  if (!b) return undefined
  const idade = chegouEm === undefined ? 0 : Math.max(0, agora - chegouEm)
  if (b.situacao !== "andamento") return idade > FINAL_MS ? undefined : b
  if (idade > ABANDONO_MS) return undefined
  if (idade > SILENCIO_MS) {
    return { situacao: "semresposta", rotulo: `no answer from the broker for ${Math.round(idade / 1000)} s`, ...(b.pct !== undefined ? { pct: b.pct } : {}) }
  }
  const passou = idade / 1000
  return {
    ...b,
    ...(b.decorrido_s !== undefined ? { decorrido_s: b.decorrido_s + passou } : {}),
    ...(b.eta_s !== undefined ? { eta_s: Math.max(0, b.eta_s - passou) } : {}),
  }
}

type ToolLike = { id: string; type: string; tool?: string; state?: unknown }

/**
 * Which tool part feeds the bar: the last ship tool part of the session (messages in order, parts in order).
 * `seen` remembers when a part was first seen, for results the engine gave no end time.
 * A pending/running part keeps the previous result on screen, so the search skips it and goes on to older ones.
 */
export function ultimoShip(
  messages: readonly { id: string }[],
  partsOf: (messageID: string) => readonly ToolLike[] | undefined,
  seen: Map<string, number>,
  now: number,
): { resultado: Resultado | undefined; chegouEm: number | undefined } | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const parts = partsOf(messages[i].id) ?? []
    for (let j = parts.length - 1; j >= 0; j--) {
      const part = parts[j]
      if (part.type !== "tool" || !part.tool || !ehFerramentaShip(part.tool)) continue
      const state = (part.state ?? {}) as { status?: string; output?: unknown; error?: unknown; time?: { end?: number } }
      if (!seen.has(part.id)) seen.set(part.id, now)
      const chegouEm = state.time?.end ?? seen.get(part.id)
      if (state.status === "completed") return { resultado: lerResultado(state.output), chegouEm }
      if (state.status === "error") {
        return { resultado: { error: { message: String(state.error ?? "").slice(0, 120) } }, chegouEm }
      }
    }
  }
  return undefined
}
