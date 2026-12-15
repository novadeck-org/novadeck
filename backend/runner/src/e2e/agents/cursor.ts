import { chat } from "../model/chat.js"
import type { AgentSetup } from "./agent.js"

const notProbed = "Grok Build harness: end-to-end probes not written yet (scaffold only)."

/** Grok Build (`agent`) against the fake model — scaffold until probes and harness pin land. */
export const cursor: AgentSetup = {
  agent: "cursor",
  name: "Grok Build",
  dialect: chat,
  banner: /./,
  bindsAtReady: true,
  keepsHookText: true,
  refused: [],
  watch: { searched: [], listed: [], stamped: [] },
  hosts: [],
  interrupted: () => /.*/,
  prepare: async () => ({}),
  absent: {
    approval: notProbed,
    background: notProbed,
    "background.command": notProbed,
    idleCommand: notProbed,
    "trust.folder": notProbed,
    "trust.hooks": notProbed,
    "hooks.off": notProbed,
    shell: notProbed,
    rewind: notProbed,
    popup: notProbed,
    questions: notProbed,
    multiSelect: notProbed,
    plan: notProbed,
    mode: notProbed,
    forms: notProbed,
    "fork.picker": notProbed,
    "fork.inPlace": notProbed,
    image: notProbed,
    pluginCopy: notProbed,
  },
}