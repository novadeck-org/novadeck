import { columns, rows, sequence } from "@novadeck/terminal"
import { wireContract, wireErrors } from "@novadeck/wire"
import { eventIterator, oc, type ContractRouterClient } from "@orpc/contract"
import { z } from "zod"

import {
  maxVoicePartLength,
  murmurSettings,
  murmurState,
  voiceChange,
  voiceState,
  voiceTranscript,
  voiceUnavailable,
} from "./addons.js"
import {
  accountLimits,
  agentDetail,
  agentIntegration,
  agentName,
  agentRef,
  setAsideRefs,
  conflictReason,
  imagePlaces,
  interruptResult,
  placesFit,
  promptFailure,
  promptResult,
} from "./agents.js"
import {
  changeFileDiff,
  changeRange,
  companionChange,
  companionLimits,
  companionItem,
  companionWindow,
  itemContent,
  maxChangeLayers,
  maxPageTroubles,
  pageLook,
  pageLookAnswer,
  pageTrouble,
  planSaveResult,
  planUnwritable,
  filePart,
  folderMatch,
  folderMatchLimits,
  maxWroteFolders,
  wroteFolder,
} from "./companions.js"
import { computerState, computerRequest, computerReply } from "./computer.js"
import {
  device,
  deviceId,
  deviceInvite,
  deviceName,
  deviceSignIn,
  linkedNames,
  maxDeviceSignIns,
  mintedDevice,
} from "./devices.js"
import { requestAnswer } from "./dialogs.js"
import { feedbackDraft, maxFeedbackText } from "./feedback.js"
import { directory, id, name } from "./fields.js"
import { forgeIntegration, forgeName } from "./forges.js"
import { closedTerminal, historyChange } from "./history.js"
import { hostLaunch, hostTranscriptKey } from "./host.js"
import { askAnswer, inboxEntry, questionsAnswer } from "./inbox.js"
import { linkTunnelAnswer, linkTunnelInput, linkTunnelSince } from "./link-tunnel.js"
import {
  followChange,
  linkMessagingSince,
  linkPost,
  linkPostAnswer,
  maxFollowed,
  rosterChange,
} from "./links.js"
import { listener, listenerSettings } from "./listener.js"
import {
  door,
  linkedCredential,
  machine,
  machineCredential,
  machineInvite,
  maxMachines,
  pairedLink,
  runnerId,
  runnerRef,
} from "./machines.js"
import { linkThreadId, messageId, terminalMessages, terminalRings, threadId } from "./messages.js"
import { linkDeviceInput } from "./pool-device.js"
import { poolHash, poolId, poolLinkSince, poolRecoverySince, poolRunnerId } from "./pool-fields.js"
import {
  linkDropInput,
  poolAdmission,
  poolLinkPlan,
  poolForgetPlan,
  poolJoinPlan,
  poolRemovePlan,
} from "./pool-machines.js"
import { poolView, poolViewSince } from "./pool-view.js"
import { preferenceChange, preferenceKey, preferenceValue, stamp } from "./preferences.js"
import {
  checkoutState,
  checkoutUpdate,
  projectSync,
  clientState,
  folderListing,
  project,
  projectsChange,
  sessionChange,
  sessionPatch,
  workspaceSession,
} from "./projects.js"
import { serverState, serverUpdateAnswer, serverUpdateSince } from "./server.js"
import { runnerSettingsChange, runnerSettingsState } from "./settings.js"
import { sliceChange } from "./slices.js"
import {
  approval,
  approvalAnswer,
  owedWakes,
  wakesAnswer,
  maxPromptImages,
  maxUploadBytes,
  maxUploadPartLength,
  startupCommand,
  terminalAttached,
  terminalControl,
  terminalChange,
  terminalEvent,
  terminalRequest,
  terminalRequestAnswer,
  busyShells,
  terminalSummary,
  terminalTitle,
  terminalMove,
  terminalMoved,
} from "./terminals.js"
import { tourPrepared } from "./tour.js"
import { maxTranscriptImages, transcriptChange, transcriptImageResult } from "./transcripts.js"
import {
  tunnelChange,
  tunnelInvite,
  tunnelSettings,
  tunnelStatus,
  tunnelUnavailable,
} from "./tunnel.js"
import {
  originFailing,
  workAnswer,
  workLeft,
  workChange,
  workClosing,
  workLimits,
  workMade,
  workPreview,
} from "./works.js"

export const errors = {
  // The wire's own, FORBIDDEN among them: a device minting another, which only the owner may.
  ...wireErrors,
  // The workspace database was written by a newer Novadeck, which this runner cannot open.
  WORKSPACE_TOO_NEW: { status: 409 },
  NOT_FOUND: { status: 404 },
  INVALID_DIRECTORY: { status: 400 },
  INVALID_FILE: { status: 400 },
  // Optional data says why, for typing into an agent's terminal (`conflictReason`).
  CONFLICT: { status: 409, data: conflictReason.optional() },
  // A plan can't be written, and why (`planUnwritable`): saving it again won't help.
  PLAN_UNWRITABLE: { status: 409, data: planUnwritable },
  TERMINAL_LIMIT: { status: 429 },
  TERMINAL_NOT_FOUND: { status: 404 },
  TERMINAL_EXITED: { status: 409 },
  CONTROL_IN_USE: { status: 409 },
  CONTROL_REQUIRED: { status: 403 },
  // The terminal's controller wrote within the `ifIdleMs` a `terminals.take` gave: it's typing.
  CONTROL_BUSY: { status: 409 },
  ALREADY_ATTACHED: { status: 409 },
  SNAPSHOT_TOO_LARGE: { status: 413 },
  UPLOAD_TOO_LARGE: { status: 413 },
  SPAWN_FAILED: { status: 500 },
  AGENT_SETUP_FAILED: { status: 500 },
  // Optional data holds the words it took out of the box first (`promptFailure`).
  PROMPT_FAILED: { status: 409, data: promptFailure.optional() },
  // A prompt a TUI would read as more than text (`promptRefusal`): a control character, a
  // command (a leading `/` or `!`) or a file or skill mention left open at its end (`@name`,
  // `$name`); or one of nothing but white space. Nothing is written. Words that follow an
  // answer as a prompt are judged alike, before any key of the answer is pressed.
  PROMPT_REFUSED: { status: 409 },
  // The turn was stopped, but the agent's input box holds text (the person's queued
  // messages, put back by the Escape) that could not be cleared out with certainty.
  BOX_NOT_CLEARED: { status: 409 },
  ANSWER_FAILED: { status: 409 },
  // An answer took, but the words that follow it (as the agent's next prompt) did not.
  WORDS_NOT_SENT: { status: 409 },
  DIALOG_CHANGED: { status: 409 },
  VOICE_UNAVAILABLE: { status: 409, data: voiceUnavailable },
  // Only for admitted callers at revision 51 or later; older callers receive CONFLICT.
  TUNNEL_UNAVAILABLE: { status: 409, data: tunnelUnavailable },
  // The agent hasn't listed its models here yet, so its cheapest can't be told: what
  // `tour.prepare` answered until revision 12, when the tour came to run on one model of
  // Novadeck's. No runner raises it now; a UI shows its message like any other refusal.
  MODELS_UNLISTED: { status: 409 },
  VOICE_FAILED: { status: 500 },
}

const procedure = oc.errors(errors)

export const contract = {
  // The handshake, which opens every connection and names the runner's lifetime as its epoch.
  ...wireContract,
  projects: {
    list: procedure.input(z.void()).output(z.array(project)),
    // The client names the project before the runner answers; a taken id is a
    // CONFLICT. Without `cwd`, the project opens in the runner owner's home directory.
    create: procedure
      .input(z.strictObject({ id, name, cwd: directory.optional() }))
      .output(project),
    rename: procedure.input(z.strictObject({ projectId: id, name })).output(project),
    // Keeps how the person arranged the switcher: `order` by id, first to last, and the
    // ones pinned, at most nine, the first in `order` (one `order` doesn't name isn't
    // pinned). Ids it doesn't have are ignored;
    // projects `order` leaves out follow, in the order they were added.
    arrange: procedure
      .input(
        z.strictObject({
          order: z.array(id).max(1000),
          pinned: z.array(id).max(1000),
        }),
      )
      .output(z.void()),
    // Closes every terminal of the project's sessions, as `terminals.close` does but
    // whichever connection controls them, then forgets the project, its sessions and its
    // agents' messages; its folder stays. A project the runner doesn't have, as one
    // removed already, is NOT_FOUND.
    remove: procedure.input(z.strictObject({ projectId: id })).output(z.void()),
    // The projects as they change, as `projectsChange` says, for a client sharing them with
    // others.
    watch: procedure.meta({ since: 5 }).input(z.void()).output(eventIterator(projectsChange)),
    // One folder of the project's directory as it is now, named by its path from the
    // project's root with `/` between names ("" for the root). The entries are sorted,
    // folders first; git's own `.git` is never among them. A project the runner doesn't
    // have is NOT_FOUND; a folder that is missing, no folder, or outside the project's
    // directory is INVALID_DIRECTORY.
    folder: procedure
      .input(z.strictObject({ projectId: id, folder: z.string().max(4096) }))
      .output(folderListing),
    // How the project's own checkout stands against its remote's main, as it is now (see
    // `checkoutState`). A project outside a git repository, or one with no remote main, is
    // `behind: null`. A project the runner doesn't have is NOT_FOUND.
    checkout: procedure.input(z.strictObject({ projectId: id })).output(checkoutState),
    // Fast-forwards the project's own checkout to its remote's main on the person's say: the
    // same `git merge --ff-only` the runner does by itself, but with tracked changes allowed
    // (git still refuses where one of them is in the way). Refused, with git's reason, while an
    // operation is half done; answers ok where there is nothing to move. A project the runner
    // doesn't have is NOT_FOUND.
    // With `path`, the repository nested at that path from the project's root (one `sync` named)
    // rather than the project's own.
    updateCheckout: procedure
      .input(z.strictObject({ projectId: id, path: z.string().max(4096).optional() }))
      .output(checkoutUpdate),
    // How each git repository in the project stands against its origin's main (see `repoSync`):
    // the project's own folder's and those nested under it. Empty for a project with none. A
    // project the runner doesn't have is NOT_FOUND.
    sync: procedure
      .meta({ since: 23 })
      .input(z.strictObject({ projectId: id }))
      .output(projectSync),
    // The person saw what main's last move in the repository at `path` (as `sync` names it) brought:
    // its `landing` goes, for every client. Nothing where there is none; NOT_FOUND for a project
    // the runner doesn't have.
    syncSeen: procedure
      .meta({ since: 23 })
      .input(
        z.strictObject({
          projectId: id,
          path: z.string().max(4096),
          // The commit the landing it saw ended at: a newer landing stays.
          to: z.string().max(128).optional(),
        }),
      )
      .output(z.void()),
  },
  sessions: {
    // In the order the person arranged them; a session created since comes first.
    list: procedure.input(z.strictObject({ projectId: id })).output(z.array(workspaceSession)),
    // The new session comes first in its project's order.
    create: procedure.input(z.strictObject({ id, projectId: id, name })).output(workspaceSession),
    rename: procedure.input(z.strictObject({ sessionId: id, name })).output(workspaceSession),
    // Keeps how the person arranged the project's sessions: `order` by id, first to last.
    // Ids it doesn't have in the project are ignored; sessions `order` leaves out follow,
    // in the order they had.
    arrange: procedure
      .input(z.strictObject({ projectId: id, order: z.array(id).max(1000) }))
      .output(z.void()),
    // Closes every terminal of the session, as `terminals.close` does but whichever
    // connection controls them, keeping each in History, then forgets the session and what
    // it kept. A session the runner doesn't have, as one removed already, is NOT_FOUND;
    // the project's last session is CONFLICT, as a project always has one.
    remove: procedure.input(z.strictObject({ sessionId: id })).output(z.void()),
    // Replaces the session's client state, which the runner stores without reading it, and
    // when the person last visited the session (null: never).
    save: procedure
      .input(
        z.strictObject({ sessionId: id, state: clientState, visitedAt: z.number().nullable() }),
      )
      .output(z.void()),
    // Changes the session's client state by `patch`, applied to the JSON the runner holds
    // without reading what it means, and when the person last visited it, where given;
    // resolves its new revision. `writer` names the client instance (any short token) and
    // `base` the revision its patch was made on, which `watch` passes on. A patch that leaves
    // no JSON object, or a state past `maxClientStateLength`, is CONFLICT and changes nothing.
    change: procedure
      .meta({ since: 4 })
      .input(
        z.strictObject({
          sessionId: id,
          writer: z.string().min(1).max(64),
          base: z.number().int().nonnegative(),
          patch: sessionPatch,
          visitedAt: z.number().nullable().optional(),
        }),
      )
      .output(z.strictObject({ revision: z.number().int().nonnegative() })),
    // Every session's changes, as `sessionChange` says, for a client sharing them with others.
    // Ends with the connection.
    watch: procedure.meta({ since: 4 }).input(z.void()).output(eventIterator(sessionChange)),
  },
  terminals: {
    // Every terminal of the session, running or saved to restore, oldest first.
    list: procedure.input(z.strictObject({ sessionId: id })).output(z.array(terminalSummary)),
    // `restore` starts where the runner's saved record of this terminal left off: in its
    // last directory (or, resuming, where that session bound), showing its saved transcript
    // before the shell's output. `resume`
    // names the agent that ran there: while it is connected, the runner resumes the
    // session it last reported in this terminal, instead of showing the transcript.
    // A session resumes in one terminal only, never beside another terminal running it.
    // `command` runs once at the new shell's first prompt, as if typed there; a shell
    // that can't run one, as without Novadeck's shell integration, is SPAWN_FAILED. A
    // command goes with neither `restore` nor `resume`. A terminal closed in the runner's
    // lifetime, or one in a project being removed, is TERMINAL_NOT_FOUND: closed for good.
    create: procedure
      .input(
        z
          .strictObject({
            id,
            sessionId: id,
            cwd: directory.optional(),
            cols: columns,
            rows,
            restore: z.boolean().optional(),
            resume: agentName.optional(),
            command: startupCommand.optional(),
            // Its title, the person's; a restored terminal keeps its saved one, and a new
            // one takes the session's next default, when left out.
            title: terminalTitle.optional(),
            // The agent's request this terminal answers (`requests`): it takes the title
            // that agent asked for, as the agent's.
            requestId: id.optional(),
            // With `restore` and `resume`: the person is looking at the terminal. A
            // sleeping agent's wake that can't resume it then starts a plain shell saying
            // why; unseen (as for a message or a turn the stop cut short), it fails with
            // SPAWN_FAILED and the terminal stays asleep as it was.
            seen: z.boolean().optional(),
            // The History row to restore as this new terminal (`history.list`): in the
            // row's own directory, with its agent resumed or its saved output above a
            // fresh shell; the terminal takes the row's title and, unless the session has
            // taken it, handle. The row goes once the restore is confirmed. A row the runner
            // doesn't have is NOT_FOUND; one that is `restoring` or `gone`, or whose agent
            // isn't connected, a CONFLICT. It goes with none of the above but `sessionId`,
            // `cols` and `rows`. A create repeated with the same new id answers with the
            // terminal the first made, never CONFLICT, so a CONFLICT is always a refusal.
            closed: id.optional(),
          })
          .refine(({ command, restore, resume }) => !command || (!restore && !resume), {
            message: "A terminal either starts a command or restores what it ran, not both.",
          })
          .refine(
            ({ closed, command, restore, resume, cwd, title, requestId }) =>
              closed === undefined ||
              (!command && !restore && !resume && !cwd && !title && !requestId),
            { message: "A closed terminal is restored as it was, with nothing else to say." },
          ),
      )
      .output(terminalSummary),
    // Agents' requests for a new terminal, made through Novadeck's MCP server, for the
    // client to open where it lays terminals out. The runner sends each to the client
    // that subscribed last and waits a few seconds for its `answerRequest`.
    requests: procedure.input(z.void()).output(eventIterator(terminalRequest)),
    // Answers a request with the terminal the client opened for it, or why it didn't.
    // One the runner no longer waits for, or sent to another client, is NOT_FOUND.
    answerRequest: procedure.input(terminalRequestAnswer).output(z.void()),
    // Agents' requests to close a terminal that runs an agent they don't lead, or to lead one,
    // for the client to approve with the person: each goes to the client that subscribed
    // last, and waits for its `answerApproval`, with no time limit, until the runner
    // withdraws it.
    approvals: procedure.input(z.void()).output(eventIterator(approval)),
    // The person's answer to an approval. One the runner no longer waits for, or sent to
    // another client, is NOT_FOUND.
    answerApproval: procedure.input(approvalAnswer).output(z.void()),
    // The agents Novadeck cut short as it stopped, for the client to ask the person whether to
    // wake: the whole list, then again with each change, empty once none is left to ask about.
    // Every client hears the same, and the first answer for a terminal stands.
    wakes: procedure.meta({ since: 64 }).input(z.void()).output(eventIterator(owedWakes)),
    // The person's answer. A terminal no longer asked about is ignored.
    answerWakes: procedure.meta({ since: 64 }).input(wakesAnswer).output(z.void()),
    // The person ends a terminal's lead: its agent's messages are a peer's from then on,
    // and the teammate and the former lead are told. A terminal with no lead is a no-op;
    // one not there is TERMINAL_NOT_FOUND.
    release: procedure.input(z.strictObject({ terminalId: id })).output(z.void()),
    // The person moves a terminal to another session of its project, running or saved,
    // without restarting it. A lead takes its whole team along, at every depth; a teammate
    // moved on its own leaves its lead. Each keeps its handle unless the session it goes to
    // has given it already, or a terminal there holds it, then draws that session's next.
    // Its team's `ledBy` ids stay, as a terminal keeps its id. Its Inbox entries and
    // the companion items its bar holds go with it, and `watch` tells each move as a `changed` with the new `sessionId`. A terminal
    // it keeps nothing of is TERMINAL_NOT_FOUND; a session it doesn't have NOT_FOUND; the
    // terminal's own session, one of another project, or one being removed, a CONFLICT, as
    // is a move while a terminal of the team is closing, being stopped to rest or woken, has
    // a brief that hasn't arrived, or waits on a request: one to open a terminal, or an
    // approval the person hasn't answered.
    move: procedure.input(terminalMove).output(terminalMoved),
    // Every terminal across sessions, running or saved: `changed` for each, `synced`, then
    // later changes (creation, title, size, foreground process, exit, restart, and its
    // shell's record let go, when it is saved again) and `removed` once it is closed.
    watch: procedure.input(z.void()).output(eventIterator(terminalChange)),
    // The terminals, in every session and project, whose shell holds work a restart would
    // end. With no agent, as `terminals.close` judges it for an agent's request: a program in
    // the foreground, a line entered whose prompt hasn't come back, or a job in the background
    // or suspended. With an agent, whose own process is its session and resumes, only work
    // beside or under it: a bound agent by the rule that keeps an idle agent from resting (a
    // process under it that it didn't come up with, a job of the shell's beside it, the agent
    // suspended), one not yet bound by the shell's jobs beside it. `unknown` are the terminals
    // the runner could not read (the system's process list failed or was too slow, or an
    // agent's start isn't recorded yet), which a client must not take for idle. Read from the
    // system when asked, on Linux and macOS a fixed number of listings for all terminals, and never sampled: a client asks while
    // someone looks at the answer (every few seconds, as a restart's card is open) and when
    // it is about to act on it, not otherwise. Calls that overlap share one read, except that `fresh` waits for a read
    // that starts after the call, so what began before it is never taken for now (a client
    // about to act on the answer asks so). CLOSING while the runner stops.
    busy: procedure
      .input(z.strictObject({ fresh: z.literal(true).optional() }).optional())
      .output(busyShells),
    attach: procedure
      .input(
        z.strictObject({
          terminalId: id,
          afterSequence: sequence.optional(),
          mode: z.enum(["control", "observe"]).optional(),
        }),
      )
      .output(eventIterator(z.union([terminalAttached, terminalEvent]))),
    write: procedure
      .input(z.strictObject({ terminalId: id, data: z.string().min(1).max(16_384) }))
      .output(z.void()),
    resize: procedure
      .input(z.strictObject({ terminalId: id, cols: columns, rows }))
      .output(z.void()),
    ack: procedure.input(z.strictObject({ terminalId: id, sequence })).output(z.void()),
    // Takes control of a terminal this client is attached to: its attachment controls from now
    // on, and the one that controlled observes, its writes and resizes refused. With
    // `ifIdleMs`, only where the controller hasn't written for that long, else CONTROL_BUSY.
    // A controller that doesn't follow `controls` couldn't learn it lost control, so keeps it:
    // CONTROL_IN_USE. Taking a terminal no one controls, or that this client does, is fine; one
    // this client isn't attached to is a CONFLICT.
    take: procedure
      .meta({ since: 8 })
      .input(
        z.strictObject({
          terminalId: id,
          ifIdleMs: z.number().int().min(0).max(60_000).optional(),
        }),
      )
      .output(z.void()),
    // Who controls each terminal this client is attached to (`TerminalControl`), as each
    // attachment starts and again as it changes. A client that follows it is handed control
    // when the controller lets go (detaches, closes or disconnects): the one of those observing
    // the terminal it used last. Lapses with the connection.
    controls: procedure.meta({ since: 8 }).input(z.void()).output(eventIterator(terminalControl)),
    // The terminal this client's person is using now, null for none: the one on screen in Focus
    // view, the selected one in Grid and Canvas, while the window has their focus. Each client
    // has one, which replaces its last and lapses with its connection, and the runner gives
    // the terminals in use the CPU of the app's own window, as the others' programs yield it
    // (a CPU weight on Linux, a priority on macOS and Windows). Changes come a few a second at
    // most to the system, however fast they are told. A terminal not there is not an error: the
    // call stands for whenever it starts.
    active: procedure.input(z.strictObject({ terminalId: id.nullable() })).output(z.void()),
    // The project this client shows now, null to say nothing of any (as a window that shows none), which the desktop app's project windows
    // tell so that what an agent asks of the person (a terminal to open, a command to approve, a
    // look at a page) goes to the window that shows the project of the terminal that asked: else
    // to the client used last, else to the one that connected last. Each client has one, which
    // replaces its last and lapses with its connection; a client that never calls it is only
    // reached by the last of these.
    showing: procedure.input(z.strictObject({ projectId: id.nullable() })).output(z.void()),
    // The terminals this client's person has in sight now, as a whole list that replaces its
    // last: really on screen and legible, which is what lets a sleeper wake. Each client has
    // its own, which lapses with its connection. A terminal no client lists is unseen, and
    // the runner may then do what would move the person's view of it, as scrolling a dialog
    // the agent's TUI holds out of view into view. Terminals not there are not an error.
    seen: procedure.input(z.strictObject({ terminalIds: z.array(id).max(256) })).output(z.void()),
    close: procedure.input(z.strictObject({ terminalId: id })).output(z.void()),
    // Renames a terminal: the runner keeps the title with the terminal, running or saved
    // to restore, and announces it on `watch`. One it keeps nothing of is
    // TERMINAL_NOT_FOUND; a new terminal takes its first title with `create`, or the
    // session's next default.
    rename: procedure
      .input(z.strictObject({ terminalId: id, title: terminalTitle }))
      .output(z.void()),
    // Hands a terminal's title back to Novadeck: the title the person gave it goes, and it
    // takes murmur's latest, else the one the agent that opened it gave, or its
    // default, as `rename` does announcing it. TERMINAL_NOT_FOUND as for `rename`.
    resetTitle: procedure.input(z.strictObject({ terminalId: id })).output(z.void()),
    // Saves a file pasted into a terminal in a folder of its own on the runner's machine,
    // for the terminal's programs to read at the absolute `path` it answers; uploads go a
    // week later. The file comes base64 in parts: one with `name`
    // starts it, and one with the `path` an earlier part answered adds to it: at `at`, its first
    // byte's place in the file, where it says (revision 45), so parts may come in any order and
    // several at once; else after what came before. A file past
    // `maxUploadBytes` is UPLOAD_TOO_LARGE and goes, a `path` the runner isn't receiving
    // is NOT_FOUND, and a terminal it keeps nothing of TERMINAL_NOT_FOUND.
    upload: procedure
      .input(
        z
          .strictObject({
            terminalId: id,
            name: z.string().min(1).max(255).optional(),
            path: directory.optional(),
            data: z.base64().max(maxUploadPartLength),
            at: z.number().int().min(0).max(maxUploadBytes).optional(),
          })
          .refine((part) => (part.name === undefined) !== (part.path === undefined), {
            message: "A part either starts a file by its name or adds to one by its path.",
          })
          .refine((part) => part.at === undefined || part.path !== undefined, {
            message: "Only a part that adds to a file says where it goes.",
          }),
      )
      .output(z.strictObject({ path: directory })),
    // Starts a fresh shell in an exited terminal, keeping its id, session and cwd; the
    // caller gains control. A running terminal is a CONFLICT. The earlier shell's screen
    // shows above the new one's, unless `resume` resumes an agent session, as for create.
    restart: procedure
      .input(z.strictObject({ terminalId: id, cols: columns, rows, resume: agentName.optional() }))
      .output(terminalSummary),
  },
  // Agents whose sessions resume once Novadeck's plugin is installed into them.
  agents: {
    // Where each agent stands. With `fresh` the runner reads the person's login environment
    // again first, as the look after an install needs, so a program just installed shows;
    // without it the environment already read is used, and no shell starts.
    list: procedure
      .input(z.strictObject({ fresh: z.boolean().optional() }).optional())
      .output(z.array(agentIntegration)),
    // Where each agent stands, as `list` without `fresh` says it, then again each time one's
    // connection changes: the person's switch in any client, or a change outside Novadeck,
    // which the runner looks for every few seconds (`lost`). Ends with the connection.
    watch: procedure
      .meta({ since: 14 })
      .input(z.void())
      .output(eventIterator(z.array(agentIntegration))),
    // Each agent's account limits, as its program last answered the runner's ask
    // (`accountLimits`): what is known now, then the whole list again each time one is read.
    // The runner asks while a client follows this, at once and then every few minutes, so
    // an account shows with none of its terminals open, and usage from outside Novadeck
    // counts. An agent that told nothing has no entry: one not installed or not signed in,
    // an account without windows, or a harness with nothing to ask. Ends with the connection.
    limits: procedure
      .meta({ since: 65 })
      .input(z.void())
      .output(eventIterator(z.array(accountLimits))),
    // What the agent in a terminal does, in more detail than its summary: a snapshot, then
    // another on each change. It follows the terminal from agent to agent, and ends when
    // the terminal is closed. An unknown terminal is TERMINAL_NOT_FOUND.
    detail: procedure.input(z.strictObject({ terminalId: id })).output(eventIterator(agentDetail)),
    // An actor's conversation, as its harness recorded it: every item so far, then each
    // later one, while the terminal's agent runs the session the actor belongs to. An
    // actor it does not have, or one whose harness keeps no transcript Novadeck reads, is
    // NOT_FOUND; the stream ends when the terminal's agent moves to another session.
    transcript: procedure
      .input(z.strictObject({ terminalId: id, actor: agentRef }))
      .output(eventIterator(transcriptChange)),
    // The picture of a prompt image a transcript item lists (`TranscriptItem.images`): `offset`
    // and `index` are the ones the item carries, `sessionId` the session it was read in. The runner finds it again in the terminal's
    // bound session's own record, never at a path the caller names, and answers it as a data URL
    // if it is a PNG, JPEG, GIF or WebP of at most 8 MiB, else with why it is none. An
    // Antigravity picture lives in a file it saved under the session's own uploads, and is
    // answered only from there. A terminal with no bound session or transcript, or a line that
    // holds no such image, is NOT_FOUND; an unknown terminal is TERMINAL_NOT_FOUND.
    transcriptImage: procedure
      .input(
        z.strictObject({
          terminalId: id,
          // The session the item was read in, as `agents.detail` names it; another bound now is
          // NOT_FOUND, so a picture is never read from a session the caller didn't mean.
          sessionId: z.string().min(1).max(256),
          offset: z.int().nonnegative(),
          index: z
            .int()
            .nonnegative()
            .max(maxTranscriptImages - 1),
        }),
      )
      .output(transcriptImageResult),
    // The rows of the terminal's screen that stand for something of its harness's own at its
    // input (a menu at its box, a view of its own, a dialog no adapter reads): a snapshot, then
    // another on each change, null while nothing shows. It follows the terminal from agent to
    // agent and ends when the terminal is closed; an unknown terminal is TERMINAL_NOT_FOUND.
    // Its own stream, apart from `detail`: it changes on every key, and costs a look at the
    // screen only while someone reads it.
    // With `screen`, each change carries the whole screen too (`sliceChange`), which costs a read
    // of all its rows on each change: for a chat with nothing yet to show, that is all.
    slice: procedure
      .input(z.strictObject({ terminalId: id, screen: z.boolean().optional() }))
      .output(eventIterator(sliceChange)),
    // Gives the terminal's agent a prompt as the person would: the text pasted into its own
    // input box as one bracketed paste, then Enter once the paste shows there, the person's
    // keys held meanwhile. A terminal without an agent bound, or one that takes no
    // bracketed paste, is a CONFLICT. With `along`, text in the box goes out with the prompt,
    // what Novadeck knows there comes out and goes back as `returned`, and a shell mode is
    // left, where the screen shows that's safe; where not, or without `along`, that's a
    // CONFLICT (see dev-docs/backend-api.md, "A box that isn't empty"); a paste that never
    // showed, or showed other than exactly the text, is PROMPT_FAILED, and what landed of it
    // stays in the box as a draft; text a TUI would read as a command or a file pick (a
    // leading `/` or `!`, a trailing `@name` or `$name`, a control character), or that is
    // nothing but white space, is PROMPT_REFUSED, writing nothing. `automatic` marks a fixed
    // line an Inbox button sends ("continue"), not words the person wrote: the turn it
    // starts is theirs to the doorbell and delivery, but takes no open ask out of the Inbox.
    // `ref` names the prompt's receipt in `agents.detail` (`promptReceipt`), which a client
    // may pick so its own copy of the prompt has the same key from the start; one the
    // terminal had already is a CONFLICT, writing nothing; without one, the runner picks it.
    // `tracked` says whether a receipt follows: not for a shell command (Codex records one
    // only once it ran, Antigravity none), nor where no agent shows in the terminal. A prompt
    // of images alone has one like any other.
    // `images` are files the person pasted into the chat, saved by `terminals.upload` on this
    // runner: each path is pasted into the agent's box on its own, as a person pastes an
    // image file, at its place in the text (`at`; before the text without it), and the agent
    // shows it as an image (Claude Code and Codex
    // as `[Image #1]`, Antigravity as an attachment line). A path this runner did not save
    // (by `terminals.upload`), or whose file is gone, is PROMPT_REFUSED, writing nothing; an
    // image the agent never shows is PROMPT_FAILED with data `{ reason: "image-not-shown" }`,
    // and what landed is cleared.
    // With `setAside`, the questions it names that the agent waits on (Claude Code's
    // AskUserQuestion, Codex's request_user_input, Antigravity's ask_question) don't refuse
    // the prompt; a ref no longer waiting is no matter: in the same
    // turn of the terminal's input, with nothing between, it is set aside and the words go.
    // Where the harness's Escape ends the turn there (Claude Code, Codex), Escape dismisses
    // it and the words follow as a prompt, images and all; where it only skips the question
    // (Antigravity), the words go as the answer to the question on screen, through its
    // Write-in, the rest skipped: no prompt, so `tracked` is false, and images there are a
    // CONFLICT (`question-words-only`), pressing nothing. A request it doesn't name, any other
    // request (an approval), a dialog not read as a question,
    // or one that doesn't go is still a CONFLICT (`pending`), pressing nothing; Escape pressed
    // without the question going is ANSWER_FAILED, the dialog turning `raw`.
    prompt: procedure
      .input(
        z
          .strictObject({
            terminalId: id,
            // Empty only with `images`: a prompt of nothing but pictures.
            text: z.string().max(16_384),
            // The paths `terminals.upload` answered for this runner, each an image the agent
            // takes first (see below); at most `maxPromptImages`.
            images: z.array(directory).min(1).max(maxPromptImages).optional(),
            // Where each image goes in the text (see `imagePlaces`); without it they lead.
            at: imagePlaces.max(maxPromptImages).optional(),
            automatic: z.literal(true).optional(),
            // Whether what the box holds may go along, or come out (see below): only where the
            // person can see it, as the chat shows it. Without it the box must be empty.
            along: z.literal(true).optional(),
            ref: agentRef.optional(),
            // The refs of the questions the person saw waiting (`agents.detail`'s requests),
            // which it sets aside to give the words (see below): only the person's own Send
            // in a chat, never an automatic prompt.
            setAside: setAsideRefs.optional(),
          })
          .refine((prompt) => prompt.text.length > 0 || prompt.images !== undefined, {
            message: "A prompt holds text, images, or both.",
            path: ["text"],
          })
          .refine((prompt) => placesFit(prompt.text, prompt.images, prompt.at), {
            message: "`at` gives each image a place in the text, in order.",
            path: ["at"],
          }),
      )
      .output(promptResult),
    // Writes keys to the agent's terminal as the person's, for what shows in `agents.slice`: a
    // chat holds no control of the terminal (`terminals.write`). A terminal with no agent, or
    // one held by a request whose dialog the chat answers, is a CONFLICT. A client sends one key
    // or edit a call, in order, and Enter on its own: a harness reads Enter right behind text
    // as part of a paste.
    keys: procedure
      .input(z.strictObject({ terminalId: id, keys: z.string().min(1).max(1024) }))
      .output(z.void()),
    // Takes what the agent's input box holds out of it and gives it to the client, as a chat
    // over the terminal is where the person writes: only what reads whole and steady off the
    // screen. Null where nothing was taken, the box's text then still in `agents.detail`'s
    // `box` (see dev-docs/backend-api.md, "One input").
    takeBox: procedure.input(z.strictObject({ terminalId: id })).output(
      z.strictObject({
        returned: z.string().nullable(),
        images: z.array(directory).optional(),
        // Where each of `images` stood in `returned` (see `imagePlaces`); absent where they led.
        at: imagePlaces.optional(),
      }),
    ),
    // Puts a client's draft in the agent's input box, with no Enter, as the person goes to the
    // terminal: `placed` false where the box isn't empty, or the text would open a picker there,
    // and the draft stays the client's.
    putBox: procedure
      .input(z.strictObject({ terminalId: id, text: z.string().min(1).max(16_384) }))
      .output(z.strictObject({ placed: z.boolean() })),
    // Empties the agent's input box as the person asked, of whatever it holds, which is gone
    // for good: `seen` is its `text` as `agents.detail`'s `box` showed it to them, and a box
    // that no longer holds that is left. `cleared` false leaves it as it was, or as the keys
    // left it, the box still in `box` (see dev-docs/backend-api.md, "One input").
    clearBox: procedure
      .input(z.strictObject({ terminalId: id, seen: z.string().min(1).max(16_384) }))
      .output(z.strictObject({ cleared: z.boolean() })),
    // Answers a request waiting on the person through its dialog in the agent's TUI, as the
    // person would with its keys: the harness's adapter reads the dialog, checks it is the
    // request's, presses what the answer takes, and resolves once the dialog went as
    // expected. A request it doesn't have is NOT_FOUND; one whose dialog isn't on screen,
    // isn't recognised, or doesn't take the answer is a CONFLICT, and one that no longer reads
    // as the dialog the answer names (its `id` changed) is DIALOG_CHANGED, both pressing
    // nothing and leaving the dialog as it is (a CONFLICT from a dialog that showed and no
    // longer reads turns it `raw`, though). Keys pressed without the dialog going as
    // expected are ANSWER_FAILED (an answer that took whose following words, sent as the
    // agent's next prompt, did not go is WORDS_NOT_SENT: the dialog was answered), after which
    // the request's dialog turns `raw`, and nothing more is pressed for it.
    answer: procedure
      .input(z.strictObject({ terminalId: id, request: agentRef, answer: requestAnswer }))
      .output(z.void()),
    // Takes back a permit of the shipping gate that stands for the terminal's agent (its
    // `agents.detail` `permits` id), as the person asked: it ends at once, with every target it
    // covered, and the agent is told. Resolves whether one stood; a terminal it doesn't have
    // is NOT_FOUND.
    takeBack: procedure
      .meta({ since: 10 })
      .input(z.strictObject({ terminalId: id, permit: z.string().min(1).max(64) }))
      .output(z.strictObject({ ended: z.boolean() })),
    // Writes a request's raw dialog (one the runner could not read, `agents.detail`'s
    // `dialog.type` "raw") to a file the person can attach to a bug report or drop into a
    // harness's test fixtures: the screen as it is now, the request's kind, tool and input,
    // the harness and its version, and the codes the adapter's read refused with. Only on this
    // call, never by itself, as the file holds the screen's text and the tool's input, which
    // the runner's logs never do. Resolves with the file's absolute path, in a `dialogs` folder
    // beside the logs. A request it doesn't have is NOT_FOUND; one whose dialog is not raw
    // (or no terminal screen to save) a CONFLICT.
    saveDialog: procedure
      .input(z.strictObject({ terminalId: id, request: agentRef }))
      .output(z.strictObject({ path: z.string().min(1).max(4096) })),
    // Presses Escape in the terminal's agent, which stops its turn in every harness, and
    // takes back out of the agent's box what stopping put there (see `interruptResult`). A
    // terminal without an agent bound is a CONFLICT; a box that still holds the queued
    // messages, which could not be read or cleared with certainty, is BOX_NOT_CLEARED: the
    // turn is stopped, and the person is to clear the box in the terminal. With `setAside`,
    // only the person's own Stop in a chat, the questions it names (as `agents.prompt`'s)
    // that the agent waits on are set aside first,
    // in the same turn of the input: Escape until it is gone (one ends the turn in Claude
    // Code and Codex; Antigravity's skips one question a press), then the turn is stopped as
    // above if it still runs. Otherwise, and for any other request or one it doesn't name, a
    // request waiting is a CONFLICT (`pending`), as for `agents.prompt`.
    interrupt: procedure
      .input(z.strictObject({ terminalId: id, setAside: setAsideRefs.optional() }))
      .output(interruptResult),
    // Installs or removes the plugin through the agent's own commands.
    set: procedure
      .input(z.strictObject({ agent: agentName, connected: z.boolean() }))
      .output(agentIntegration),
  },
  // Forges whose pull requests the Worktrees panel shows, through each one's own signed-in
  // command-line tool (forges.ts).
  forges: {
    // Where each forge stands. With `fresh` the runner reads the person's login environment
    // and each repository's remote again first, and asks each tool afresh whether it is signed
    // in, as the look after an install or a sign-in needs. With `cached` it asks no tool and
    // reads no remote, answering with the hosts already known, as the app's start needs.
    list: procedure
      .input(
        z
          .strictObject({ fresh: z.boolean().optional(), cached: z.boolean().optional() })
          .optional(),
      )
      .output(z.array(forgeIntegration)),
    // Switches a forge on or off; the switch is stored, so it survives restarts.
    set: procedure
      .input(z.strictObject({ forge: forgeName, enabled: z.boolean() }))
      .output(forgeIntegration),
  },
  // Terminals closed in the last 7 days, per project, to restore (`terminals.create`
  // with `closed`).
  history: {
    // A project's closed terminals, newest first, each with whether it can be restored now.
    // A project with none, or that the runner doesn't have, lists none.
    list: procedure.input(z.strictObject({ projectId: id })).output(z.array(closedTerminal)),
    // Every project's closed terminals: each `changed`, `synced`, then later changes
    // (a close, a restore's progress and outcome, a prune), as `terminals.watch` reports
    // terminals. An availability found by checking files is only as of when the list was read.
    watch: procedure.input(z.void()).output(eventIterator(historyChange)),
  },
  // Each tracked git worktree against its repository's main branch, for the Worktrees panel
  // (works.ts). A work is keyed by its worktree's root.
  works: {
    // Every project's works: each `changed`, `synced`, then later changes (new lines, a
    // look, a conflict found or gone, a worktree closed or no longer tracked).
    watch: procedure.input(z.void()).output(eventIterator(workChange)),
    // One event each time the runner starts tracking a worktree (any project's), from the
    // moment of subscribing: nothing replayed, no `synced`. Costs the runner no git reads.
    made: procedure.input(z.void()).output(eventIterator(workMade)),
    // The person has read the work as it is now: what's unread starts again from here. A
    // root with no work is NOT_FOUND.
    look: procedure.input(z.strictObject({ root: directory })).output(z.void()),
    // Shows the work as a changes item on a terminal's bar, as an agent's `show` with
    // `changes` would, and gives the item's id. The bar is its owner's, or, for a work with
    // no owner, `terminalId`'s. A root with no work, or no bar to show it on, is NOT_FOUND.
    show: procedure
      .input(z.strictObject({ root: directory, terminalId: id.optional() }))
      .output(z.strictObject({ itemId: id })),
    // A file of a project, by its path from the project's folder, as it would be once the
    // project's works merge onto main: main's copy and what each work that changes the file
    // carries onto it (its hunks in main's line numbers, whether main still has the lines
    // they changed), each read as the worktree is on disk now. A file that may hold secrets,
    // is binary or is too large is `unavailable`. A project with no such work answers main's
    // copy and no works; a file of no repository, `main: null`.
    preview: procedure
      .input(z.strictObject({ projectId: id, path: z.string().min(1).max(companionLimits.path) }))
      .output(workPreview),
    // Closes the worktree on the person's say: its uncommitted work (and commits only a
    // detached HEAD reaches) is kept on a ref, its folder removed, and its branch deleted only
    // when Novadeck made it and the main branch holds all of it (squash merges count). Without
    // `force` a worktree that holds uncommitted files or commits main lacks is not closed but
    // answered `closed: false` with what it holds, for the person to confirm; one that is
    // `safe` (works.ts), read afresh, closes without that, unless it holds uncommitted files
    // by then. Refused as a
    // CONFLICT, saying why, while its owner's agent is working in it, and when git can't be
    // read or it has submodules. A root with no work is NOT_FOUND.
    close: procedure
      .input(z.strictObject({ root: directory, force: z.boolean().optional() }))
      .output(workClosing),
    // Fetches origin now in every repository the project's works are in, so main, conflicts and
    // pull requests are as of now. Answers once every fetch has ended, failed or not (a failure
    // keeps the repository's last `fetchedAt`); the works are read again before it does. A
    // project with no works answers at once.
    fetch: procedure.input(z.strictObject({ projectId: id })).output(z.void()),
    // The repositories of the project's works whose origin fails to fetch now, oldest failure
    // first; none while each one's last fetch succeeded. Read from what the runner keeps, with
    // no git run, so a client may ask often.
    origins: procedure
      .meta({ since: 19 })
      .input(z.strictObject({ projectId: id }))
      .output(z.array(originFailing).max(workLimits.origins)),
    // The worktrees of these terminals that would stay if they closed now, read afresh. The
    // others go by themselves once their terminal closes: what is `safe` (works.ts), and what
    // holds nothing main lacks. For a client to ask the person before it closes the terminals.
    leaving: procedure
      .meta({ since: 63 })
      .input(z.strictObject({ terminalIds: z.array(id).max(workLimits.left) }))
      .output(z.array(workLeft).max(workLimits.left)),
    // What the person said of the worktrees `leaving` named, before they close the terminals: one
    // to trash is closed as `works.close` does with `force` once its terminal has closed, and any
    // other stays, whatever became of it since it was named. It holds for that terminal's close, if it
    // comes within a minute, and takes the place of an earlier answer. One whose worktree
    // belongs to another terminal by now counts for nothing.
    answerLeaving: procedure
      .meta({ since: 63 })
      .input(z.strictObject({ answers: z.array(workAnswer).max(workLimits.left) }))
      .output(z.void()),
  },
  // What agents show and the person attaches beside terminals: items held by a terminal's
  // bar or an undocked window, kept across restarts as pointers to files, pages and plans.
  companions: {
    // A session's items and windows. An unknown session is NOT_FOUND.
    list: procedure
      .input(z.strictObject({ sessionId: id }))
      .output(z.strictObject({ items: z.array(companionItem), windows: z.array(companionWindow) })),
    // Every item and window across sessions: each, `synced`, then later changes, as
    // `terminals.watch` reports terminals. What comes before `synced` is a set, applied
    // whole at `synced`. After it, each change is the latest state of its item or window,
    // in the order they first changed since the reader last caught up, so a reference
    // (an item's holder window, a window's item, an item's terminal) may name one not yet
    // reported, or one whose removal follows. They agree once the stream is idle.
    watch: procedure.input(z.void()).output(eventIterator(companionChange)),
    // What an item points at, read now, then again each time it changes, until it is
    // deleted. A file that may hold secrets is unavailable as `secret` unless `reveal` is the
    // path the item points at, the file the person chose to show: an item pointed at
    // another file since (a project window re-pointed) is `secret` again, and revealed again
    // if pointed back.
    // An unknown item is NOT_FOUND.
    // A folder item lists the folder `within` names, a path from the one it points at (the top;
    // "" is the top itself), never one outside it nor a secret one: that is unavailable as
    // `missing` or `secret`; the listing is read again as the folder changes.
    content: procedure
      .input(
        z.strictObject({
          itemId: id,
          reveal: z.string().max(4096).optional(),
          within: z.string().max(4096).optional(),
        }),
      )
      .output(eventIterator(itemContent)),
    // An item's file from `offset`, up to `partBytes` bytes, for a kind the client reads in
    // parts (a video, a recording), read only while the file is as `stamp` (its content's)
    // names it: else `changed`. One that may hold secrets is `secret` unless `reveal` is the
    // path the item points at, as in `content`. An unknown item, or one of a kind not read in
    // parts, is NOT_FOUND. With `file`, a model's, it is that file beside it, one its content
    // lists, by its name there and as its own stamp names it; never shown when it may hold
    // secrets, whatever `reveal`; a `file` its model doesn't name is NOT_FOUND. A folder item's
    // `path` is a file of the folder, from its top, which is read as the file's own kind is (an
    // image up to `folderLimits.thumbnail` bytes, for a thumbnail; a video, a recording, a PDF or
    // a 3D model as an item of its kind is), with the stamp its listing gave: never one outside
    // the folder, through a link too, nor a secret one (`secret`), nor one in a secret folder.
    // With `file`, an HTML file's (a web page's), it is a file beside the page, by its name from the
    // page's folder (`/` between names, decoded): a style, picture or font of the page's folder or
    // under it, never one outside it (`..`, a link out), nor one that may hold secrets, which
    // is `missing`; read with the stamp it has now, so no part of it is `changed`, and the `stamp`
    // given is not read. With `file`, a Markdown file's (`isMarkdownPath`), it is a picture the
    // document shows, by the address it writes (decoded): a path from the document's folder,
    // `..` too, or an absolute one, of a picture's type (`isPictureFile`) by its name and by the
    // file it leads to, up to `markdownLimits.picture` bytes, never one that may hold secrets
    // (`secret`), whatever `reveal`; read with the stamp it has now, as a page's file is.
    part: procedure
      .input(
        z.strictObject({
          itemId: id,
          stamp: z.string().max(128),
          offset: z.int().nonnegative(),
          reveal: z.string().max(4096).optional(),
          file: z.string().max(4096).optional(),
          path: z.string().min(1).max(4096).optional(),
        }),
      )
      .output(filePart),
    // One file of a changes item as a selection of its layers changed it: the file's diff
    // and the text of each side, as one range of layers (see
    // `changeFileDiff`). A layer no longer there is left out, as is a file the selection
    // did not change (no runs). An unknown item, or one that is no change, is NOT_FOUND.
    changeFile: procedure
      .input(
        z.strictObject({
          itemId: id,
          path: z.string().min(1).max(companionLimits.path),
          layers: z.array(z.string().min(1).max(128)).min(1).max(maxChangeLayers),
        }),
      )
      .output(changeFileDiff),
    // The files a selection of a changes item's layers changed as one range (see
    // `changeRange`), with the range's own counts: what the pane lists for a range of two or more
    // layers (a Shift+click), instead of its layers' files added up. An unknown item, or one that
    // is no change, is NOT_FOUND.
    changeRange: procedure
      .input(
        z.strictObject({
          itemId: id,
          layers: z.array(z.string().min(1).max(128)).min(1).max(maxChangeLayers),
        }),
      )
      .output(changeRange),
    // The person read a file of a changes item, by the name its content lists it under: the
    // item's content names it in `read` until the file changes again. Kept across restarts
    // with the Worktrees panel's memory. A file the change as a whole does not list is not
    // marked. An unknown item, or one that is no change, is NOT_FOUND.
    changeRead: procedure
      .input(z.strictObject({ itemId: id, path: z.string().min(1).max(companionLimits.path) }))
      .output(z.void()),
    // Writes the person's edit to a plan kept in a file, atomically, unless the file
    // changed since `basedOn`, the stamp the edit was made on: then nothing is written and
    // the plan as it now stands comes back. A plan kept in an agent's transcript can't be
    // written, and nor can one past 256 KiB, a file that is gone, one in a folder the
    // runner may not write to, or an item that is no plan: PLAN_UNWRITABLE, saying why
    // (`gone`, `folder`, `transcript`, `too-large`, `not-a-plan`, `outside`). An unknown item is NOT_FOUND.
    save: procedure
      .input(
        z.strictObject({
          itemId: id,
          text: z.string().max(companionLimits.plan),
          basedOn: z.string().max(128),
        }),
      )
      .output(planSaveResult),
    // Attaches a file the person picked to a terminal's bar, by a path absolute or from
    // the terminal's directory, or led by `~` for the person's home. A terminal the runner keeps
    // nothing of is TERMINAL_NOT_FOUND; a path that is no file or folder is INVALID_FILE, saying why.
    attach: procedure
      .input(
        z.strictObject({
          terminalId: id,
          path: z.string().min(1).max(4096),
          lines: z
            .strictObject({ from: z.int().min(1), to: z.int().min(1) })
            .refine(({ from, to }) => to >= from)
            .optional(),
          title: z.string().min(1).max(256).optional(),
        }),
      )
      .output(companionItem),
    // The folders a path being typed may be, for a terminal's folder tab: those under the
    // path's parent whose names start as its last part does (all of them for a path ending in
    // `/`), by name, at most `folderMatchLimits.matches`, each with how many entries it holds and
    // whether a folder item shows it. The path is led by `~` for the person's home, or is read
    // from the terminal's directory. Only folders are named, never a hidden one unless the last
    // part starts with a dot, and never one that may hold secrets, nor anything under one; a
    // parent that isn't a folder, or can't be read, names none. A terminal the runner keeps
    // nothing of is TERMINAL_NOT_FOUND.
    folders: procedure
      .input(z.strictObject({ terminalId: id, path: z.string().max(companionLimits.path) }))
      .output(z.array(folderMatch).max(folderMatchLimits.matches)),
    // The folders outside the project that the agents of a terminal's session wrote a file in,
    // as their harnesses' tool calls told (a command's output is told by none): the latest
    // first, once each, at most `maxWroteFolders`. Never a folder inside the session's project
    // or under the terminal that wrote it, one a harness keeps for itself (its plans, memory, conversations
    // and logs, not the rest of its home), one that may hold secrets, or one that is gone.
    // Kept with the terminals, so it outlives a restart. A terminal the runner keeps nothing of
    // is TERMINAL_NOT_FOUND.
    wroteTo: procedure
      .input(z.strictObject({ terminalId: id }))
      .output(z.array(wroteFolder).max(maxWroteFolders)),
    // Points a file's item at another file of its own kind, by a path absolute or from the
    // folder of the file it points at now: the same item, holder and id, with a later
    // version, as the person stepping through a folder's files does. A file that may hold
    // secrets opens onto its gate. What the item's bar held under the new pointer is
    // replaced. An unknown item is NOT_FOUND, a project window's item a CONFLICT, and an
    // item that is no file, a path that is no file, or a file of another kind INVALID_FILE,
    // saying why.
    repoint: procedure
      .input(z.strictObject({ itemId: id, path: z.string().min(1).max(4096) }))
      .output(companionItem),
    // Opens a file in the session's project window, by a path absolute or from the
    // session's project folder: the item the window holds is pointed at it, with a later
    // version, or, with no project window yet, one is made under `windowId` holding a new
    // item. A session has one project window at most. An unknown session is NOT_FOUND, a
    // taken window id a CONFLICT, and a path that is no file INVALID_FILE, saying why.
    openInProject: procedure
      .input(z.strictObject({ sessionId: id, path: z.string().min(1).max(4096), windowId: id }))
      .output(z.strictObject({ item: companionItem, window: companionWindow })),
    // Tells the runner what went wrong on a page item while it showed its show `shown` (its
    // version then), as the pane saw it. The runner tells the agent that showed it, once per
    // show, at the next prompt the person gives it, for a page served from this machine
    // only. An unknown item, one that is no page, one not an agent's, a show other than its
    // latest, or a page elsewhere is let be.
    pageTrouble: procedure
      .input(
        z.strictObject({
          itemId: id,
          shown: z.int().min(1),
          troubles: z.array(pageTrouble).min(1).max(maxPageTroubles),
        }),
      )
      .output(z.void()),
    // Agents' looks at a page item, made through Novadeck's MCP server, for the client to
    // picture: the runner sends each to the client that subscribed last and waits a few
    // seconds for its `answerLook`.
    looks: procedure.input(z.void()).output(eventIterator(pageLook)),
    // Answers a look with a picture of the page, or why there's none. One the runner no
    // longer waits for, or sent to another client, is NOT_FOUND.
    answerLook: procedure.input(pageLookAnswer).output(z.void()),
    // Moves an item onto a terminal's bar, from a bar or a window, which goes with it; what
    // that bar held under the same pointer is replaced. An unknown item is NOT_FOUND, an
    // unknown terminal TERMINAL_NOT_FOUND, and one of another session, or the item of a
    // project window, which stays in it, a CONFLICT.
    move: procedure.input(z.strictObject({ itemId: id, terminalId: id })).output(companionItem),
    // Moves an item into a new window the client names; a taken id, or the item of a
    // project window, is a CONFLICT.
    undock: procedure.input(z.strictObject({ itemId: id, windowId: id })).output(companionWindow),
    // Deletes an item and the window holding it; closing a window is this call.
    close: procedure.input(z.strictObject({ itemId: id })).output(z.void()),
    // Gives a window the person's title. An unknown window is NOT_FOUND, a project window,
    // which its file names, CONFLICT.
    renameWindow: procedure
      .input(z.strictObject({ windowId: id, title: terminalTitle }))
      .output(z.void()),
    // Gives a window its item's name again; errors as `renameWindow` does.
    resetWindowTitle: procedure.input(z.strictObject({ windowId: id })).output(z.void()),
  },
  // The person's Inbox: what agents ask and tell them (see dev-docs/agent-messaging.md).
  inbox: {
    list: procedure.input(z.void()).output(z.array(inboxEntry)),
    watch: procedure.input(z.void()).output(eventIterator(z.array(inboxEntry))),
    answer: procedure.input(z.strictObject({ id, answer: askAnswer })).output(z.void()),
    // Answers an ask of several questions, all at once; errors as `answer` does.
    answerQuestions: procedure
      .meta({ since: 9 })
      .input(z.strictObject({ id, answers: questionsAnswer }))
      .output(z.void()),
    // Marks entries read: a tell stays listed, resolved, a finished turn is removed, an ask is
    // not touched. Unknown ids are skipped.
    read: procedure.input(z.strictObject({ ids: z.array(id).max(1000) })).output(z.void()),
    // The person dismisses an open ask without answering it: it stays listed, resolved, and its
    // agent is told at its next hook. One that isn't an open ask is NOT_FOUND.
    dismiss: procedure.input(z.strictObject({ id })).output(z.void()),
  },
  // Agents' feedback drafts for the people building Novadeck (see `feedbackDraft`): the app
  // shows each in its feedback card for the person to send or discard.
  feedback: {
    // The drafts waiting, oldest first, then again on each change.
    watch: procedure.input(z.void()).output(eventIterator(z.array(feedbackDraft))),
    // Drops a draft once the app sent it or the person discarded it; its agent isn't told.
    // One the runner doesn't hold is NOT_FOUND.
    settle: procedure
      .input(z.strictObject({ id, outcome: z.enum(["sent", "discarded"]) }))
      .output(z.void()),
    // Asks the agent in a terminal to write feedback about Novadeck from its session, with the
    // person's hint (empty for none): a message relayed from the person, delivered as their
    // Inbox answers are, waking an idle agent and waiting behind a turn in progress. The draft
    // arrives later with `asked`. An unknown terminal is TERMINAL_NOT_FOUND; one with no agent
    // session bound is NOT_FOUND; one whose earlier request is still waiting is CONFLICT.
    ask: procedure
      .input(z.strictObject({ terminalId: id, hint: z.string().max(maxFeedbackText) }))
      .output(z.void()),
  },
  messages: {
    // A terminal's threads and messages with their states. An unknown terminal is
    // TERMINAL_NOT_FOUND.
    list: procedure.input(z.strictObject({ terminalId: id })).output(terminalMessages),
    // What the terminal's doorbell rings and the hooks' deliveries say after sequence `since`
    // (0 for all the runner keeps), for the terminal's view to draw: `list` carries the latest
    // sequence (`ringSeq`), so a reader asks once it grew. An unknown terminal is TERMINAL_NOT_FOUND.
    rings: procedure
      .input(z.strictObject({ terminalId: id, since: z.number().int().nonnegative() }))
      .output(terminalRings),
    // What `list` says, then again on each change to the terminal's threads, messages or
    // delivery state, or to the pause, until the terminal is gone. An unknown terminal is
    // TERMINAL_NOT_FOUND.
    watch: procedure
      .input(z.strictObject({ terminalId: id }))
      .output(eventIterator(terminalMessages)),
    // Pauses messaging across the whole runner, every project and session, or resumes it.
    // The switch is stored, so it survives restarts; while paused, agents' messages are
    // held.
    pause: procedure.input(z.strictObject({ paused: z.boolean() })).output(z.void()),
    // Releases a held thread, and its pair's other held threads: their holds end, their held
    // messages are delivered, and their idle counts start afresh. One the runner does not keep
    // is NOT_FOUND.
    release: procedure.input(z.strictObject({ thread: threadId })).output(z.void()),
    // Stops a thread: its messages not yet delivered or leased are gone, their senders told
    // the person stopped it, and a send between the pair is refused for 10 minutes after the
    // later of the stop and the thread's last message. One the runner does not keep is
    // NOT_FOUND; stopping a stopped thread does nothing.
    stop: procedure.input(z.strictObject({ thread: threadId })).output(z.void()),
  },
  // Voice input, transcribed on this machine (see `voiceState`).
  voice: {
    // The addon's state, then again on each change.
    watch: procedure.input(z.void()).output(eventIterator(voiceState)),
    // Downloads the engine, unless it is there, and the model that suits this computer
    // (turbo, or small where turbo would not run well), checks that they transcribe, and
    // makes the model the one used. The person does not choose it. It returns once the
    // install starts; `watch` shows its progress, and its end or failure. One already
    // installing is a CONFLICT, and a build without an engine for this platform is
    // VOICE_UNAVAILABLE, whose data says why (see `voiceUnavailable`).
    install: procedure.input(z.void()).output(z.void()),
    // Stops an install, keeping what had finished before it. Nothing installing is fine.
    cancel: procedure.input(z.void()).output(z.void()),
    // Removes the engine and every model, and turns voice input off by choice: it is no
    // longer wanted, until the next install.
    uninstall: procedure.input(z.void()).output(z.void()),
    // Changes the settings given; the others stay. Turning voice input on before any
    // install says it is wanted, for the install to turn on.
    set: procedure.input(voiceChange).output(z.void()),
    // Adds audio to a clip being recorded, which the client names: 16 kHz mono 16-bit
    // little-endian PCM, base64, at the byte `offset` into the clip. Audio past
    // `maxVoiceSeconds` is UPLOAD_TOO_LARGE, and a part past the start of a clip the
    // runner does not have NOT_FOUND. Voice input that cannot be used is VOICE_UNAVAILABLE.
    // Clips nobody transcribes are forgotten after a few minutes.
    record: procedure
      .input(
        z.strictObject({
          clipId: id,
          offset: z.int().nonnegative(),
          data: z.base64().max(maxVoicePartLength),
        }),
      )
      .output(z.void()),
    // Transcribes a recorded clip and forgets it. `terminalId` names the terminal it is
    // dictated into, whose project, branch, folders, files and prompts the runner hints to
    // the engine to spell them right. An unknown clip is NOT_FOUND, voice input that
    // cannot be used VOICE_UNAVAILABLE, and an engine that fails VOICE_FAILED, saying why.
    transcribe: procedure
      .input(z.strictObject({ clipId: id, terminalId: id.optional() }))
      .output(voiceTranscript),
    // Forgets a clip without transcribing it. An unknown clip is fine.
    discard: procedure.input(z.strictObject({ clipId: id })).output(z.void()),
  },
  // Murmur, the local model that writes terminals' titles (see
  // `murmurState`).
  murmur: {
    // The addon's state, then again on each change.
    watch: procedure.input(z.void()).output(eventIterator(murmurState)),
    // Downloads the engine and the model, unless they are there, and checks that they
    // describe on this computer's graphics. It returns once the install starts; `watch` shows
    // its progress, and its end or failure. One already installing, or a computer the desktop
    // app saw only software rendering on, is a CONFLICT. An install's earlier `unsupported`
    // verdict is cleared by installing again, which checks anew.
    install: procedure.input(z.void()).output(z.void()),
    // Stops an install, keeping what had finished before it. Nothing installing is fine.
    cancel: procedure.input(z.void()).output(z.void()),
    // Removes the engine and the model, and turns murmur off by choice: it is no longer
    // wanted, until the next install.
    uninstall: procedure.input(z.void()).output(z.void()),
    // Changes the settings given; the others stay. Turning murmur on before any install
    // says it is wanted, for the install to turn on.
    set: procedure.input(murmurSettings.partial()).output(z.void()),
    // Counts a session of the app the one-time offer of murmur was shown in, which it stops
    // after three of.
    noteOffered: procedure.input(z.void()).output(z.void()),
  },
  settings: {
    get: procedure.input(z.void()).output(runnerSettingsState),
    // Changes the settings given; the others stay. From revision 37 the person's settings
    // (`personSettings`) take `at` and `carried` as `preferences.set` does, and `get` and `watch`
    // answer when each was set (`at`).
    set: procedure.input(runnerSettingsChange).output(z.void()),
    // The settings as they are now, then again each time a client changes them, so every
    // device the person uses follows. Ends with the connection.
    watch: procedure.meta({ since: 7 }).input(z.void()).output(eventIterator(runnerSettingsState)),
  },
  // The person's own preferences, which follow them from device to device (see
  // `preferenceChange`; dev-docs/backend-api.md, "Preferences").
  preferences: {
    // Every preference kept, and the revision they are at (`writer` null).
    get: procedure.meta({ since: 7 }).input(z.void()).output(preferenceChange),
    // Keeps `value` as the preference `key`, or forgets it for null, as `writer` (a client
    // instance's own short token, which `watch` passes on) changed it; resolves the new
    // revision. A key past `maxPreferences` is a CONFLICT. From revision 37 the newest wins,
    // key by key: `at` says when the person made the change (the runner's clock where left
    // out), and the runner keeps it stamped newer than what it held, so a person's change is
    // never ignored; one `carried` from another runner keeps its `at` and is dropped where it is
    // older than what the runner holds. A forgotten key is kept as null with its stamp, outside
    // `maxPreferences` (the oldest past `maxForgottenPreferences` go). It answers the stamp kept.
    set: procedure
      .meta({ since: 7 })
      .input(
        z.strictObject({
          key: preferenceKey,
          value: preferenceValue.nullable(),
          writer: z.string().min(1).max(64),
          at: stamp.optional(),
          carried: z.boolean().optional(),
        }),
      )
      .output(z.strictObject({ revision: z.number().int().nonnegative(), at: stamp.optional() })),
    // Every preference first, then each change: a reader slower than the changes gets each
    // key once, as it is when it reads it. Ends with the connection.
    watch: procedure.meta({ since: 7 }).input(z.void()).output(eventIterator(preferenceChange)),
  },
  // Devices with credentials of their own (dev-docs/backend-api.md, "Devices"). A connection
  // proved by the owner's token, or the desktop app's own, is the owner's; one proved by a
  // device's credential is that device's.
  devices: {
    // Gives a new device its own credential, which its handshake's token then is: answered
    // once, as the runner keeps only its hash. The owner's only (FORBIDDEN to a device);
    // `maxDevices` not revoked at once, a CONFLICT.
    mint: procedure
      .meta({ since: 6 })
      .input(z.strictObject({ name: deviceName }))
      .output(mintedDevice),
    // The devices not revoked, oldest first.
    list: procedure.meta({ since: 6 }).input(z.void()).output(z.array(device)),
    // Revokes a device's credential: its sessions end at once, and its next handshake is
    // UNAUTHORIZED with `{ reason: "revoked" }`. The owner or any device may revoke any device
    // (from revision 39; before, a device only itself, FORBIDDEN otherwise): a device can
    // already run anything here, and a lost phone must be removable from another. One not
    // listed is NOT_FOUND.
    revoke: procedure
      .meta({ since: 6 })
      .input(z.strictObject({ id: deviceId }))
      .output(z.void()),
    // A sign-in link for a phone or browser (`deviceInvite`): one use, good for ten minutes,
    // kept in memory. The owner's or a device's. FORBIDDEN unless the person's Experimental
    // Machines switch is on here (the `machines` preference); a runner with no address it is
    // reached at (NOVADECK_PUBLIC_URL) is a CONFLICT.
    invite: procedure.meta({ since: 39 }).input(z.void()).output(deviceInvite),
    // (A page trades the link's code for a device at the runner's `POST /sign-in`, which
    // answers an HttpOnly cookie its WebSocket then signs in by: dev-docs/backend-api.md,
    // "Devices".)
    // Names a device anew, as the person calls it. The owner or any device may rename any
    // device, as any may revoke one; one not listed is NOT_FOUND.
    rename: procedure
      .meta({ since: 39 })
      .input(z.strictObject({ id: deviceId, name: deviceName }))
      .output(device),
    // The device the calling session is, or null for the owner's (a desktop app's): how a page
    // signed in by its cookie knows which listed device is itself.
    me: procedure.meta({ since: 39 }).input(z.void()).output(device.nullable()),
    // Where a phone or browser comes in through this runner (its page's URL), or why it can't.
    door: procedure.meta({ since: 39 }).input(z.void()).output(door),
    // The phones and browsers signed in here, newest first (`maxDeviceSignIns` at most), then
    // again on each change, for the person to be told of each once: one is read once a frontend
    // marks it so (`readSignIns`), or its device is signed out. Ends with the connection.
    signIns: procedure
      .meta({ since: 39 })
      .input(z.void())
      .output(eventIterator(z.array(deviceSignIn).max(maxDeviceSignIns))),
    // Marks sign-ins read, for every frontend; ids it doesn't keep are skipped. The owner's alone
    // (from revision 48; before, any device's): a device that signed in by a link someone else
    // saw would read its own note, and the person would never hear of it. FORBIDDEN to a device
    // (the runner's gate, as `mint`).
    readSignIns: procedure
      .meta({ since: 39 })
      .input(z.strictObject({ ids: z.array(z.string().min(1).max(64)).max(maxDeviceSignIns) }))
      .output(z.void()),
  },
  // This computer's listener for other devices (dev-docs/backend-api.md, "A desktop's
  // listener"): a desktop app's runner listens for phones, browsers and other machines only
  // once the person turns it on, at the address they give.
  listener: {
    // How it stands, and what the person set. `settable` only for a desktop app's runner, to
    // its own app (the owner); a server's listener is set where it runs, and is told as off.
    get: procedure.meta({ since: 42 }).input(z.void()).output(listener),
    // Turns it on at `settings` (or moves it there), or off for null, which keeps the address
    // for next time; answers how it then stands, which is `failed` where it couldn't listen.
    // The owner's alone: FORBIDDEN to a device, and on a runner whose listener isn't set from
    // here. An address that isn't an origin over https, wss, or http on this computer at the
    // listener's port is a CONFLICT saying so. It listens only while Machines is on here.
    set: procedure
      .meta({ since: 42 })
      .input(z.strictObject({ settings: listenerSettings.nullable() }))
      .output(listener),
  },
  // The tunnel (revision 46): a phone reaches this computer from anywhere through a blind relay
  // (architecture/tunnel-design.md). The owner's alone: FORBIDDEN to a device, a linked runner
  // or an invite.
  tunnel: {
    // A pairing dialog holds relay access until it closes or its owner session ends.
    pairing: procedure
      .meta({ since: 60, scope: "owner" })
      .input(z.strictObject({ active: z.boolean() }))
      .output(z.void()),
    // What the person set: the relay, on or off, and whether a secret is kept.
    get: procedure.meta({ since: 46, scope: "owner" }).input(z.void()).output(tunnelSettings),
    // Changes what the person sets; turning it on the first time makes its host keys. A relay
    // address that isn't one is a CONFLICT, and so is `rebind` while the tunnel is off. Answers
    // the settings as they then are.
    set: procedure.meta({ since: 46, scope: "owner" }).input(tunnelChange).output(tunnelSettings),
    // A pairing link for a phone: one use, ten minutes, this slot and relay; a new one ends the one
    // before it. Revision 51 callers get TUNNEL_UNAVAILABLE when no code can be issued, naming
    // another confirmed issuer if one is ready. Older callers get CONFLICT with the same guidance.
    invite: procedure.meta({ since: 46, scope: "owner" }).input(z.void()).output(tunnelInvite),
    // "Forget every phone": new host keys and so a new slot; every phone of the old slot is
    // signed out and its connections end, and unspent links stop working. Answers how many
    // phones were signed out.
    forget: procedure
      .meta({ since: 46, scope: "owner" })
      .input(z.void())
      .output(
        z.strictObject({ phones: z.number().int().min(0), shared: z.literal(true).optional() }),
      ),
    // Emergency Forget previews every omitted member and requires this exact owner's consent.
    forgetPlan: procedure
      .meta({ since: poolRecoverySince, scope: "owner" })
      .input(
        z.strictObject({
          exclude: z
            .array(poolRunnerId)
            .max(maxMachines)
            .refine((ids) => new Set(ids).size === ids.length),
        }),
      )
      .output(poolForgetPlan),
    forgetPool: procedure
      .meta({ since: poolRecoverySince, scope: "owner" })
      .input(z.strictObject({ tx: poolId }))
      .output(z.strictObject({ phones: z.number().int().min(0).max(64) })),
    // How it stands now.
    status: procedure.meta({ since: 46, scope: "owner" }).input(z.void()).output(tunnelStatus),
    // How it stands now, then again on each change (on or off, connected, the relay's state, a
    // problem, the binding, the phones, the slot), at most one each 100 ms. Ends with the
    // connection.
    watch: procedure
      .meta({ since: 47, scope: "owner" })
      .input(z.void())
      .output(eventIterator(tunnelStatus)),
  },
  // A headless server's updates (revision 49; dev-docs/server.md, "Updating from a frontend").
  // The owner's and a device's: a device may already run `novadeck-server update` in a terminal
  // here. Null where the runner isn't a server install, as a desktop app's or a dev run's.
  server: {
    // What it runs, the newest release on its channel as last checked, and its update.
    state: procedure
      .meta({ since: serverUpdateSince })
      .input(z.void())
      .output(serverState.nullable()),
    // The state, then again on each change: an update's phase, a check, how the last one ended.
    // Ends with the connection, which an update's restart ends.
    watch: procedure
      .meta({ since: serverUpdateSince })
      .input(z.void())
      .output(eventIterator(serverState.nullable())),
    // Checks for the newest release now, unless it checked in the last minute; answers the state.
    check: procedure
      .meta({ since: serverUpdateSince })
      .input(z.void())
      .output(serverState.nullable()),
    // Starts what `novadeck-server update` does: the newest release on its channel, checked
    // against its SHA256SUMS and attestation, then a restart. It names no release, so nothing
    // else can be installed. Answers once it has started, or why it didn't; `watch` follows it.
    update: procedure.meta({ since: serverUpdateSince }).input(z.void()).output(serverUpdateAnswer),
  },
  // Other runners this one is linked to (dev-docs/backend-api.md, "Machines"). The owner's
  // and a device's: a device may already run any command here.
  machines: {
    // Full authoritative pool snapshots, distinct from the ordinary direct-link list.
    pool: procedure.meta({ since: poolViewSince }).input(z.void()).output(poolView),
    // Initial state is read under the subscription; every event replaces the complete view.
    watchPool: procedure
      .meta({ since: poolViewSince })
      .input(z.void())
      .output(eventIterator(poolView)),
    // The linked runners, oldest link first.
    list: procedure.meta({ since: 35 }).input(z.void()).output(z.array(machine).max(maxMachines)),
    // The linked runners, then again on each change. Ends with the connection.
    watch: procedure
      .meta({ since: 35 })
      .input(z.void())
      .output(eventIterator(z.array(machine).max(maxMachines))),
    // A one-use invite another runner joins with, good for ten minutes and kept in memory. A
    // runner with no address others reach it at (NOVADECK_PUBLIC_URL) is CONFLICT.
    invite: procedure.meta({ since: 35 }).input(z.void()).output(machineInvite),
    // Links this runner to the one that made `invite`, at `url`; this one dials it from now on.
    // An invite refused, spent or expired is FORBIDDEN; a runner that can't be reached, or
    // too old to link, an address that isn't one, or one linked already (removed first, on both
    // sides, to link again), is a CONFLICT saying so.
    join: procedure
      .meta({ since: 35 })
      .input(
        z.strictObject({
          url: z.string().min(1).max(2048),
          invite: z.string().min(1).max(512),
        }),
      )
      .output(machine),
    // Ends the link here and forgets it. From revision 38 the other side is told to forget it
    // too (`link.drop`), now or, where it can't be reached, once it is, after the revokes that
    // wait for it; meanwhile the machine is no longer listed, and joining it again waits for
    // that. One not linked is NOT_FOUND.
    remove: procedure
      .meta({ since: 35 })
      .input(z.strictObject({ id: runnerId }))
      .output(z.void()),
    // Preview a cut without changing membership; only this session can confirm its frozen plan.
    removePlan: procedure
      .meta({ since: poolRecoverySince })
      .input(z.strictObject({ id: poolRunnerId }))
      .output(poolRemovePlan),
    removePool: procedure
      .meta({ since: poolRecoverySince })
      .input(z.strictObject({ id: poolRunnerId, tx: poolId }))
      .output(z.void()),
    // Only the current session can confirm the exact sign-outs it reviewed.
    linkPlan: procedure
      .meta({ since: poolLinkSince })
      .input(z.strictObject({ id: poolRunnerId }))
      .output(poolLinkPlan),
    confirmLink: procedure
      .meta({ since: poolLinkSince })
      .input(z.strictObject({ tx: poolId, digest: poolHash }))
      .output(z.void()),
    // Explicit two-sided admission for older peers.
    joinPlan: procedure
      .meta({ since: poolRecoverySince, scope: "owner" })
      .input(z.strictObject({ id: poolRunnerId }))
      .output(poolJoinPlan),
    joinPool: procedure
      .meta({ since: poolRecoverySince, scope: "owner" })
      .input(z.strictObject({ tx: poolId }))
      .output(z.void()),
    // Only owners and directly signed-in destination devices may see or approve these requests.
    // The handler records the exact session that saw a digest and checks it again on approval.
    admissions: procedure
      .meta({ since: poolRecoverySince })
      .input(z.void())
      .output(
        z
          .array(poolAdmission)
          .max(maxMachines)
          .refine((requests) =>
            requests.every((request, index) => index === 0 || requests[index - 1]!.tx < request.tx),
          ),
      ),
    approve: procedure
      .meta({ since: poolRecoverySince })
      .input(z.strictObject({ tx: poolId, digest: poolHash, allow: z.boolean() }))
      .output(z.void()),
    // Changes the word a machine goes by here, folded as a project's name is; one another
    // machine has, or one that folds to nothing, is a CONFLICT.
    rename: procedure
      .meta({ since: 35 })
      .input(z.strictObject({ id: runnerId, word: z.string().trim().min(1).max(64) }))
      .output(machine),
    // A device credential on that machine for the frontend asking (revision 37), which then
    // dials it at its `url`: this runner asks it to mint one over the link (`link.device`),
    // naming the caller as that machine keeps it: the owner's connection is this runner's
    // desktop app, a device is itself. Each mint replaces the caller's earlier credential
    // there. None, with why (`refused`), where that machine signed the caller out, which it
    // mints over only with `asked` (the person signing in again), where its link isn't up, or
    // where it is too old to mint. One not linked is NOT_FOUND; that machine's own refusal (it
    // has as many devices as it keeps) a CONFLICT in its words. A web page's (a session with an
    // origin, revision 39) is a ticket (`expiresAt`): good for one handshake there within two
    // minutes, from that page only, kept nowhere. A ticket spent or expired is UNAUTHORIZED
    // with `{ reason: "ticket" }`, and the page asks for another.
    credential: procedure
      .meta({ since: 37 })
      .input(z.strictObject({ id: runnerId, asked: z.boolean().optional() }))
      .output(machineCredential),
  },
  // What a linked runner calls of this one, over the link's own connection
  // (dev-docs/backend-api.md, "Machines"). Each is scoped to links: no other session may call it.
  link: {
    // Trades an invite, given as the handshake's token, for a credential bound to the caller's
    // runner id; pairing again with the same invite answers a fresh one and drops the earlier.
    // A runner linked already, by another invite, is a CONFLICT. The only call an invite may make.
    pair: procedure
      .meta({ since: 35, scope: "link" })
      .input(z.strictObject({ runner: runnerRef, verifiedWss: z.boolean().optional() }))
      .output(pairedLink),
    // The first call of every connection, both ways: who calls, by the id its credential is
    // bound to (another is FORBIDDEN) and its name now. Until it passes, any other `link.*` on
    // the connection is FORBIDDEN.
    hello: procedure
      .meta({ since: 35, scope: "link" })
      .input(z.strictObject({ runner: runnerRef, verifiedWss: z.boolean().optional() }))
      .output(z.strictObject({ runner: runnerRef })),
    // Revision 50 readers, dormant until sharing's all-member gate. Only a current link
    // principal with matching greetings and verified pairing/dial evidence may call this.
    tunnel: procedure
      .meta({ since: linkTunnelSince, scope: "link" })
      .input(linkTunnelInput)
      .output(linkTunnelAnswer),
    // This runner's agents, its projects and their handles: everything, `synced`, then each
    // change (an agent's at most once a second); a reconnect starts over. Ends with the link.
    roster: procedure
      .meta({ since: linkMessagingSince, scope: "link" })
      .input(z.void())
      .output(eventIterator(rosterChange)),
    // Gives this runner a message from one of the caller's agents for one of its own. The same
    // id from the same runner answers where it stands now; with other text, or from another
    // runner, it is a CONFLICT. A refusal is an answer, never an error.
    post: procedure
      .meta({ since: linkMessagingSince, scope: "link" })
      .input(linkPost)
      .output(linkPostAnswer),
    // Where the caller's posts it names stand, the threads the two share that are held or
    // stopped, `synced`, then each change of either. Ends with the link.
    follow: procedure
      .meta({ since: linkMessagingSince, scope: "link" })
      .input(z.strictObject({ open: z.array(messageId).max(maxFollowed) }))
      .output(eventIterator(followChange)),
    // The person released or stopped a thread the two share, on the caller's runner: this one
    // does the same to what it holds of it. Both are idempotent; a thread it doesn't have is
    // nothing to do.
    release: procedure
      .meta({ since: linkMessagingSince, scope: "link" })
      .input(z.strictObject({ thread: linkThreadId }))
      .output(z.void()),
    stop: procedure
      .meta({ since: linkMessagingSince, scope: "link" })
      .input(z.strictObject({ thread: linkThreadId }))
      .output(z.void()),
    // Mints a device credential here for one of the person's frontends, as the caller names it
    // (`linkedDevice`), replacing the one this runner gave it before (its sessions end); or
    // revokes it with `revoke`, as when the person signed that device out on the caller, which
    // is nothing to do for one it never gave. One revoked here, by the person on this runner, is
    // minted over only with `asked`: until then the answer is null. Revision 37. From 39 a
    // frontend that is a web page names its `origin`, which the credential minted is bound to
    // (`pageOrigin`); a runner before it drops it, so the caller asks it for none then.
    device: procedure
      .meta({ since: 37, scope: "link" })
      .input(linkDeviceInput)
      .output(linkedCredential),
    // The caller removed this runner (`machines.remove`): this one forgets the link too, as its
    // own remove does, once the answer is sent. Revision 38.
    drop: procedure.meta({ since: 38, scope: "link" }).input(linkDropInput).output(z.void()),
    // The names the caller's own devices go by now (revision 40): this runner renames the rows
    // it keeps for them (`link.device` named them), and skips ids it keeps none for. The caller
    // sends a device's new name as the person renames it, and every name each time the link
    // comes up, so a rename made while this runner couldn't be reached gets here once it can.
    names: procedure.meta({ since: 40, scope: "link" }).input(linkedNames).output(z.void()),
  },
  // Novadeck's tour, a live run of Novadeck's own agent in a folder of Novadeck's.
  tour: {
    // Readies a run, always on Nova at medium effort (its lead on GPT-6.1 Terra, its team on GPT-6
    // Luna), paid for by Novadeck
    // (revision 21; from 12 to 20 on opencode, and before 12 on the person's own agent, named in
    // `agent`, which is now ignored, so an older UI still works against a newer runner): waits
    // for Nova to be in place, downloading it where it isn't (from 26 to 32 it refused while
    // Nova's switch was off; from 33 Nova has none), checks that Nova's model service gives it a
    // ticket, removes the projects open at the tour's folder, closing their terminals, empties the
    // folder and writes the agent's brief there, and answers how to start it (`tourPrepared`).
    // Nova failing to download (the download's own words are the error's message), a ticket the
    // service refuses (its words are the error's message), a folder there that isn't Novadeck's,
    // or a run already being readied is a CONFLICT. Any changes nothing.
    prepare: procedure.input(z.strictObject({ agent: agentName.optional() })).output(tourPrepared),
    // Called as the tour is offered: starts Nova's download in the background where it isn't in
    // place, so it is there by the time the person presses Start, and tries one that failed again;
    // answers at once. From 26 to 32 it did nothing, as Nova's switch downloaded Nova then.
    fetch: procedure.meta({ since: 21 }).input(z.void()).output(z.void()),
    // Whether the tour is worth offering now (revision 34): Nova's model service says its free
    // model has money left (`GET /nova/v1/status`) and can be reached. False once it's spent,
    // switched off, or out of reach, so a new person isn't offered a tour that can't run; true
    // where the service answers without saying, as an older one does.
    available: procedure.meta({ since: 34 }).input(z.void()).output(z.boolean()),
    // Rings the tour's start line to the agent in the terminal, where its launch line took
    // none (`brief: "doorbell"`): the doorbell delivers it once the agent's prompt shows. One
    // whose agent hasn't shown in the terminal yet, or that isn't in the tour's folder, is a CONFLICT.
    brief: procedure.input(z.strictObject({ terminalId: id })).output(z.void()),
    // Rings the agent in one of the tour's terminals (in its folder) a fixed line to carry on
    // with its brief from the step it is on, where it has gone quiet. A terminal elsewhere, or
    // whose agent hasn't shown yet, is a CONFLICT.
    nudge: procedure.input(z.strictObject({ terminalId: id })).output(z.void()),
    // Rings the agent in a terminal of the tour's folder the artist's brief, as `brief` rings
    // the lead's: the artist is an agent on no team, started by the tour beside the others.
    // As `brief`, a terminal elsewhere or whose agent hasn't shown yet is a CONFLICT; so is no
    // run, no lead yet, a terminal that is the lead or has one, or a run whose artist is
    // another terminal. Asking again for the same terminal rings nothing twice.
    artist: procedure.input(z.strictObject({ terminalId: id })).output(z.void()),
    // The person keeps the project: its folder stops being the tour's (the marker goes, the
    // project's own AGENTS.md replaces the sandbox's rules, the tour's Claude Code settings
    // go), its lead is told, and the run is forgotten. A later run starts in another folder.
    // With no run in memory (the runner started since) it keeps every marked tour folder that is
    // open as a project, and with none it does nothing.
    keep: procedure.input(z.void()).output(z.void()),
  },
  computer: {
    watch: procedure.meta({ since: 58 }).input(z.void()).output(eventIterator(computerState)),
    stop: procedure.meta({ since: 58 }).input(z.void()).output(z.void()),
  },
  // What the app that started the runner hands it and follows of it (revision 41), as the
  // desktop app's main process does over its own connection, which once went over the utility
  // process's parent port. Scoped to the owner: FORBIDDEN to a device, and no linked runner or
  // invite may call it (dev-docs/backend-api.md, "Host").
  host: {
    // Following these requests advertises support for the life of this connection.
    computer: procedure
      .meta({ since: 58, scope: "owner" })
      .input(z.void())
      .output(eventIterator(computerRequest)),
    computerReply: procedure
      .meta({ since: 58, scope: "owner" })
      .input(computerReply)
      .output(z.void()),
    // The key saved transcripts are sealed with, as the app unwrapped it from the system's
    // keychain (`hostTranscriptKey`), or null where none can be kept safe: the first one a
    // runner is given settles it, and it ignores the rest. A runner that keeps a key of its
    // own, as a standalone runner's key file, is a CONFLICT.
    transcriptKey: procedure
      .meta({ since: 41, scope: "owner" })
      .input(z.strictObject({ key: hostTranscriptKey.nullable() }))
      .output(z.void()),
    // Ends the runner, as quitting the app does: it saves every terminal, ends their shells
    // and exits. Answered as the end begins; the connection goes with the runner. A runner whose
    // end is its system's alone (one no app started) is a CONFLICT.
    close: procedure.meta({ since: 41, scope: "owner" }).input(z.void()).output(z.void()),
    // Whether any agent is at work (its turn, its subagents or jobs, or a wake it scheduled):
    // as it is now, then each time that changes. Ends with the connection.
    working: procedure
      .meta({ since: 41, scope: "owner" })
      .input(z.void())
      .output(eventIterator(z.boolean())),
    // What the app's launch check says of this runner (`hostLaunch`), as it stands now, then
    // each time it changes, so a client that connects later is told what one there from the
    // start heard. Ends with the connection.
    launch: procedure
      .meta({ since: 41, scope: "owner" })
      .input(z.void())
      .output(eventIterator(hostLaunch)),
  },
}

/** The raw oRPC client. Applications use `connectRunner` from `@novadeck/runner-client`. */
export type WireClient = ContractRouterClient<typeof contract>
export type ErrorCode = keyof typeof errors
