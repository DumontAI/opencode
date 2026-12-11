// Dumont-only (see dumont/README.md, "Ship progress bar"): the two-line ship bar above the prompt.
// Reads the last `ship` MCP tool part of the open session from the synced store; no connection of its own.
import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import { useParams } from "@solidjs/router"
import { useSync } from "@/context/sync"
import { estadoAgora, linhas, ultimoShip, type Barra } from "./ship-progress"

const seen = new Map<string, number>()

export function ShipProgressBar() {
  const params = useParams()
  const sync = useSync()
  // A 1 s clock: elapsed and ETA move between two calls, a final result goes away, a silent broker is told.
  const [now, setNow] = createSignal(Date.now())
  const timer = setInterval(() => setNow(Date.now()), 1000)
  onCleanup(() => clearInterval(timer))
  const last = createMemo(() => {
    const id = params.id
    if (!id) return undefined
    const data = sync().data
    return ultimoShip(data.message[id] ?? [], (messageID) => data.part[messageID] as never, seen, Date.now())
  })
  const bar = (): Barra | undefined => {
    const u = last()
    return u ? estadoAgora(u.resultado, u.chegouEm, now()) : undefined
  }
  return (
    <Show when={bar()} keyed>
      {(b) => {
        const l = linhas(b, 80)
        const tone =
          b.situacao === "erro"
            ? "text-text-critical-base"
            : b.situacao === "concluido"
              ? "text-text-success-base"
              : b.situacao === "semresposta"
                ? "text-text-warning-base"
                : "text-text-interactive-base"
        return (
          <div
            data-component="ship-progress"
            class="w-full mb-2 rounded-[12px] border border-border-weak-base bg-background-base px-3 py-2 text-12-regular"
          >
            <div class="text-text-strong truncate">{l.topo}</div>
            <div class={`${tone} truncate font-mono`}>{l.base}</div>
          </div>
        )
      }}
    </Show>
  )
}
