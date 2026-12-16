import { join } from "node:path"

import { withLaunch } from "@novadeck/harness-core/decode"
import type { Harness, LaunchProfile } from "@novadeck/harness-core/harness"
import {
  chosenFlags,
  forgottenUnits,
  keptFlags,
  resumeFlags,
} from "@novadeck/harness-core/kept-flags"
import { useField } from "@novadeck/harness-core/launch-args"

import { box, slice } from "./box.js"
import { conversation, conversations } from "./conversation.js"
import { decode } from "./decode.js"
import { dialogs } from "./dialogs.js"
import { home } from "./home.js"
import { fallbacks, installer } from "./install.js"
import { limited, programOf } from "./limited.js"
import { messaging } from "./messaging.js"
import { choose, readModels, unlistedEfforts } from "./models.js"
import {
  connected,
  connectedFile,
  connect,
  disconnect,
  files,
  hook,
  hookDialect,
} from "./plugin.js"
import { conversational, shapes } from "./shapes.js"
import { commands, info, kept, shims, valued } from "./shim.js"
import {
  heldScreen,
  hooksTrusted,
  screenMarker,
  screenVersion,
  signedOut,
  title,
} from "./startup.js"
import { namedTranscript, transcripts } from "./transcripts.js"

const resumeGraceMs = 15_000

const launch: LaunchProfile = {
  start: ["agent"],
  initialPrompt: (line) => Promise.resolve(["agent", line]),
  resumed: (claim, { sessionId, ready, readyMs }) =>
    sessionId === claim
      ? "worked"
      : sessionId !== null || (ready && readyMs >= resumeGraceMs)
        ? "failed"
        : "waiting",
  resume: (session, choice = {}, carried = []) => [
    "agent",
    ...choose(choice),
    ...resumeFlags(carried, choice, kept),
    "-r",
    session,
  ],
  kept: (argv) => keptFlags(argv, kept),
  forgets: (words) => forgottenUnits(words, kept),
  chosen: (words) => chosenFlags(words, kept),
  models: readModels,
  unlistedEfforts,
  choose,
  owned: {
    flags: {
      "-m": useField("model"),
      "--model": useField("model"),
      "-r": useField("resume"),
      "--resume": useField("resume"),
      "-p": useField("message"),
      "--single": useField("message"),
    },
  },
}

export const cursor = {
  id: "cursor",
  plugin: "cursor",
  installer,
  fallbacks,
  identifies: async (program, install) => (await programOf(install))?.program === program,
  conversation,
  conversations,
  home,
  bookkeeping: (install) => [home(install)],
  connected,
  marker: (install) => join(install.plugin, connectedFile),
  connect,
  disconnect,
  hookDialect,
  hook,
  files,
  limited,
  shims,
  nonSession: { commands, flags: info, takesValue: valued, takesMany: [], print: kept.print },
  transcripts: { ...transcripts, shapes, conversational },
  transcriptOf: namedTranscript,
  wakes: false,
  hookGate: true,
  records: false,
  coverage: {
    session: "partial",
    activity: "partial",
    attention: "partial",
    actors: "partial",
    transcripts: "partial",
    planning: "unsupported",
    usage: "unsupported",
    limits: "unsupported",
    context: "unsupported",
  },
  decode: (report) => withLaunch(decode(report), report, launch.kept),
  dialogs,
  heldScreen,
  hooksTrusted,
  signedOut,
  title,
  screenVersion,
  screenMarker,
  launch,
  messaging,
  box,
  slice,
} satisfies Harness
