import type { BackendSink, OwedWake, OwedWakes, TerminalKey } from "@novadeck/core/port"
import { createStore } from "@novadeck/core/store"
import type { Workspace } from "@novadeck/core/types"

import { othersOf, runAgent, sleeping, waking } from "./terminals"
import type { DemoActionGroup } from "./types"

// How long a demo agent takes to come back once the person wakes it, in ms.
const backMs = 1_500

// The agents the last stop cut short, as the runner's backend has them: asked about, they sleep,
// and those the person wakes start, then rest.
export const createDemoWakes = (
  dispatch: () => BackendSink["dispatch"] | undefined,
): {
  readonly wakes: OwedWakes
  readonly ask: (agents: readonly { key: TerminalKey; why: OwedWake["why"] }[]) => void
} => {
  const pending = createStore<readonly OwedWake[]>([])
  const keys = new Map<string, TerminalKey>()
  return {
    ask: (agents) => {
      for (const { key } of agents) {
        keys.set(key.terminalId, key)
        dispatch()?.(sleeping(key, "claude"))
      }
      pending.update(() => agents.map(({ key, why }) => ({ terminalId: key.terminalId, why })))
    },
    wakes: {
      pending,
      answer: (terminalIds, wake) => {
        pending.update((before) => before.filter((each) => !terminalIds.includes(each.terminalId)))
        if (!wake) return
        for (const id of terminalIds) {
          const key = keys.get(id)
          if (!key) continue
          dispatch()?.(waking(key, "claude"))
          setTimeout(() => dispatch()?.(runAgent(key, "claude")), backMs)
        }
      },
    },
  }
}

const reasons = ["running", "waking", "messages"] as const

// The Agents group for the question Novadeck opens with soon after it stopped.
export const wakeGroups = (
  controls: ReturnType<typeof createDemoWakes>,
  workspace: () => Workspace | undefined,
): readonly DemoActionGroup[] => [
  {
    section: "Agents",
    title: "Cut short by a stop",
    actions: [
      {
        label: "Ask to wake selected",
        hint: "Modal: one agent, with Leave asleep and Wake agent",
        run: ({ selected, note }) => {
          const key = selected()
          if (!key) return note("Select a terminal first.")
          controls.ask([{ key, why: "running" }])
        },
      },
      {
        label: "Ask to wake several",
        hint: "Modal: up to three agents of this session, each with a box and what it was doing",
        run: ({ selected, note }) => {
          const key = selected()
          if (!key) return note("Select a terminal first.")
          const others = othersOf(workspace(), key)
          if (others.length === 0) return note("Add a second terminal first.")
          const keys = [key, ...others.map(({ id }) => ({ ...key, terminalId: id }))].slice(0, 3)
          controls.ask(keys.map((each, index) => ({ key: each, why: reasons[index]! })))
        },
      },
    ],
  },
]
