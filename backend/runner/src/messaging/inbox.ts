import { randomUUID } from "node:crypto"

import {
  agentAsk,
  askAnswer as replyAnswer,
  hiddenIn,
  inboxContent,
  inboxTextLimits,
  isAgentName,
  maxAskOptions,
  maxAskQuestions,
  maxCommandLines,
  maxQuestionOptions,
  maxInboxResolved,
  questionsAnswer,
  unsafeInLine,
  type AgentAsk,
  type AgentName,
  type AskAnswer as ReplyAnswer,
  type InboxEntry as ListedEntry,
  type QuestionsAnswer,
  type Sent,
  type TerminalMessages,
} from "@novadeck/protocol"
import { Latest } from "@novadeck/wire/server"
import { z } from "zod"

import { DomainError } from "../errors.js"
import type { RootChange } from "../harnesses/roots.js"
import { logs } from "../log.js"
import { firstFew, shorten } from "../text.js"
import {
  allowSend,
  byteLength,
  cleanInboxText,
  cleanText,
  maxDeliveryBytes,
  personSender,
  rates,
  recentSends,
  retentionMs,
  undelivered,
  type Message,
} from "./messages.js"
import { noticeText } from "./notice-format.js"
import type { Happening, Reports } from "./peers.js"
import {
  clampedTurn,
  reportOf,
  ReportLog,
  type LoggedReport,
  type LogWrite,
  type TurnContent,
} from "./report-log.js"
import { deliveredBytes } from "./sending.js"

// The runner's own entries, which never hold the placeholders a UI reads in.
type InboxEntry = Sent<ListedEntry>

const log = logs.for("inbox")

// Resolved entries stay as the Messages pane's history, and the latest few of them are listed
// to the Inbox, resolved, as its own (`Inbox.list`).
export type StoredEntry = InboxEntry & {
  readonly state: "open" | "answered" | "read" | "withdrawn" | "gone"
  readonly settledAt?: number
  /**
   * How a withdrawn ask ended: the person dismissed it, its agent withdrew it, or the
   * person's reply in the terminal did. Only an ask its agent withdrew is not listed to the
   * Inbox, as one withdrawn before this was recorded, which has no cause.
   */
  readonly cause?: "dismissed" | "withdrawn" | "replied"
  /** Ended for want of its session after a restart, not by a different one: it reopens if it binds. */
  readonly lapsed?: true
  /** A settled ask the person cleared from the Inbox in a build that had Clear: not listed. */
  readonly cleared?: true
  /** What the person answered an ask with: the option they chose, and the words they wrote. */
  readonly answer?: string
}
export type InboxRecords = {
  entries(): readonly StoredEntry[]
  /** Saves the entry, and the log row it makes, if given, in one transaction. */
  saveEntry(entry: StoredEntry, report?: LogWrite): void
  /** Saves the entries in one transaction. */
  saveEntries(entries: readonly StoredEntry[]): void
  answerEntry(entry: StoredEntry, message: Message): void
  /** Removes the entries, and the log rows `reportIds` names, in one transaction. */
  removeEntries(ids: readonly string[], reportIds?: readonly string[]): void
  /** Every row of the report log but its bodies. */
  reports(): readonly LoggedReport[]
  /** Saves log rows in one transaction; a row's body stays as it was where `body` is null. */
  saveReports(writes: readonly LogWrite[]): void
  removeReports(ids: readonly string[]): void
  /** The bodies of the rows with these ids that have one. */
  reportBodies(ids: readonly string[]): ReadonlyMap<string, string>
}
export const memoryInbox = (): InboxRecords => {
  const entries = new Map<string, StoredEntry>()
  const reports = new Map<string, LogWrite>()
  const report = ({ row, body }: LogWrite) =>
    void reports.set(row.id, { row, body: body ?? reports.get(row.id)?.body ?? null })
  return {
    entries: () => [...entries.values()],
    saveEntry: (entry, write) => {
      entries.set(entry.id, entry)
      if (write) report(write)
    },
    saveEntries: (all) => {
      for (const entry of all) entries.set(entry.id, entry)
    },
    answerEntry: (entry) => void entries.set(entry.id, entry),
    removeEntries: (ids, reportIds = []) => {
      for (const id of ids) entries.delete(id)
      for (const id of reportIds) reports.delete(id)
    },
    reports: () => [...reports.values()].map(({ row }) => row),
    saveReports: (writes) => {
      for (const write of writes) report(write)
    },
    removeReports: (ids) => {
      for (const id of ids) reports.delete(id)
    },
    reportBodies: (ids) =>
      new Map(
        ids.flatMap((id) => {
          const body = reports.get(id)?.body
          return body === null || body === undefined ? [] : [[id, body] as const]
        }),
      ),
  }
}

export type TurnOwner = Omit<InboxEntry, "id" | "at" | "content">
type Owner = TurnOwner
/** What a turn entry holds of its end. */
export type TurnFields = Omit<TurnContent, "kind">
type Host = {
  owner(terminalId: string): Owner | undefined
  reply(
    terminalId: string,
    askId: string,
    subject: string,
    text: string,
    commit: (message: Message) => void,
    choice?: Choice,
  ): void
  changed(terminalId: string): void
  exists(terminalId: string): boolean
  /**
   * Which of the log's `rows` are still wanted (see `Inbox.sweepLog`), judged once per
   * call: those of a session a terminal or History holds, and a terminal's latest few
   * others. Undefined where that can't be told (a read failed, the runner is stopping): the
   * sweep is skipped. Without it, a row lives while the terminal that made it exists.
   */
  keeps?(rows: readonly LoggedReport[]): ((row: LoggedReport) => boolean) | undefined
  replyState(askId: string): Message | undefined
  forgetReplies(ids: readonly string[]): void
}

const subject = z
  .string()
  .transform(cleanInboxText)
  .pipe(
    z
      .string()
      .trim()
      .min(1)
      .max(inboxTextLimits.line)
      // Subjects must stay one line after cleaning.
      .refine((text) => !unsafeInLine.test(text), "Use one line for the subject"),
  )
const markdown = z.string().max(inboxTextLimits.markdown)
// A command an agent asks the person to run, kept as written, with every part of it in
// sight: refused where it holds a character that draws as nothing, which could push the
// rest past a run of blank rows, or more lines than the person reads before running it.
// The Inbox marks long runs of blank lines and spaces where it shows one.
const command = z
  .string()
  .transform((text) => cleanInboxText(text).trim())
  .pipe(
    z
      .string()
      .min(1)
      .max(inboxTextLimits.command)
      .superRefine((text, context) => {
        const hidden = hiddenIn(text)
        if (hidden)
          context.addIssue({
            code: "custom",
            message: `The command holds a character that draws as nothing (${hidden}); use only characters that show`,
          })
        if (text.split("\n").length > maxCommandLines)
          context.addIssue({
            code: "custom",
            message: `Keep the command to ${maxCommandLines} lines or fewer`,
          })
      }),
  )
const option = z.strictObject({
  label: subject,
  summary: z
    .string()
    .transform(cleanInboxText)
    .pipe(z.string().max(inboxTextLimits.summary))
    .nullable()
    .optional(),
  details: markdown.nullable().optional(),
  code: z.strictObject({ path: subject, text: markdown }).nullable().optional(),
})
// One of several questions an agent asks at once: a header and a question that clean to one
// line and some text, its options (a label and a summary each), whether several may be picked,
// and its pick.
const question = z.strictObject({
  header: z
    .string()
    .transform((text) => cleanInboxText(text).trim() || null)
    .pipe(
      z
        .string()
        .max(inboxTextLimits.header)
        .refine((text) => !unsafeInLine.test(text), "Use one line for a question's header")
        .nullable(),
    )
    .nullable()
    .optional(),
  question: z
    .string()
    .transform((text) => cleanInboxText(text).trim())
    .pipe(z.string().min(1).max(inboxTextLimits.question)),
  options: z
    .array(option.pick({ label: true, summary: true }))
    .min(1)
    .max(maxQuestionOptions),
  multi_select: z.boolean().optional(),
  recommend: z
    .number()
    .int()
    .min(0)
    .max(maxQuestionOptions - 1)
    .nullable()
    .optional(),
})
const requestedShape = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text") }),
  z.strictObject({
    type: z.literal("options"),
    options: z.array(option).min(1).max(maxAskOptions),
    recommend: z
      .number()
      .int()
      .min(0)
      .max(maxAskOptions - 1)
      .nullable()
      .optional(),
  }),
  z.strictObject({
    type: z.literal("action"),
    command,
    // A folder that cleans to nothing is no folder, as when it is left out.
    directory: z
      .string()
      .transform((text) => cleanInboxText(text).trim() || null)
      .pipe(
        z
          .string()
          .max(inboxTextLimits.directory)
          // One line, as the protocol's folder is (`unsafeInLine`), with nothing that draws as nothing.
          .refine(
            (text) => !unsafeInLine.test(text) && !hiddenIn(text),
            "Use one plain line for the folder",
          )
          .nullable(),
      )
      .nullable()
      .optional(),
    done_label: subject,
  }),
  z.strictObject({
    type: z.literal("questions"),
    questions: z.array(question).min(1).max(maxAskQuestions),
  }),
])
const askRequest = z.strictObject({
  subject,
  body: markdown,
  details: markdown.nullable().optional(),
  hard_to_undo: z.string().max(inboxTextLimits.hardToUndo).nullable().optional(),
  shape: requestedShape.nullable().optional(),
})
const tellRequest = z.strictObject({ subject, body: markdown })
const doneRequest = tellRequest
/**
 * Whether a field of a request says nothing: some models fill every field a tool lists, those
 * they don't mean with null, an empty string or the plain shape.
 */
const blank = (value: unknown): boolean =>
  value === null ||
  value === undefined ||
  (typeof value === "string" && value.trim() === "") ||
  (typeof value === "object" && "type" in value && value.type === "text")
/**
 * An `ask` request as either a withdrawal, by the id it gives, or a new ask, without the
 * `withdraw` it leaves blank.
 */
const askOrWithdrawal = (
  request: unknown,
): { readonly withdraw: string } | { readonly ask: unknown } => {
  if (typeof request !== "object" || request === null || !("withdraw" in request))
    return { ask: request }
  const { withdraw, ...rest } = request
  if (blank(withdraw)) return { ask: rest }
  if (typeof withdraw !== "string") throw new Error("Give withdraw the id that ask returned.")
  if (!Object.values(rest).every(blank))
    throw new Error("Give withdraw alone, with no other fields: it asks nothing new.")
  return { withdraw: withdraw.trim() }
}
const failure = (error: unknown) => ({
  ok: false as const,
  reason: error instanceof Error ? error.message : "Novadeck couldn't save that item.",
})
const same = (entry: InboxEntry, owner: Owner | undefined): boolean =>
  owner !== undefined &&
  entry.projectId === owner.projectId &&
  entry.workspaceSessionId === owner.workspaceSessionId &&
  entry.agent === owner.agent &&
  entry.sessionId === owner.sessionId

// A plain-text record of everything the person saw, retained after the sheet clears.
const askText = (ask: AgentAsk): string => {
  const { shape } = ask
  const choices =
    shape.type === "options"
      ? shape.options
          .map((each, index) =>
            [
              `${index + 1}. ${each.label}${shape.recommend === index ? " (recommended)" : ""}`,
              each.summary,
              each.details,
              each.code && `${each.code.path}\n${each.code.text}`,
            ]
              .filter(Boolean)
              .join("\n\n"),
          )
          .join("\n\n")
      : shape.type === "action"
        ? [shape.command, shape.directory, shape.doneLabel].filter(Boolean).join("\n")
        : shape.type === "questions"
          ? shape.questions
              .map((each, at) =>
                [
                  `${at + 1}. ${each.header ? `${each.header}: ` : ""}${each.question}${each.multiSelect ? " (pick any)" : ""}`,
                  ...each.options.map(
                    (choice, index) =>
                      `   - ${choice.label}${each.recommend === index ? " (recommended)" : ""}${choice.summary ? `: ${choice.summary}` : ""}`,
                  ),
                ].join("\n"),
              )
              .join("\n\n")
          : null
  return [
    ask.subject,
    ask.body,
    ask.details,
    ask.hardToUndo && `Hard to undo: ${ask.hardToUndo}`,
    choices,
  ]
    .filter(Boolean)
    .join("\n\n")
}

/**
 * The person's answer to an ask: to one of options, words or an action (`inbox.answer`), or to
 * one of several questions, all of them at once (`inbox.answerQuestions`).
 */
export type AskAnswer =
  | ReplyAnswer
  | { readonly type: "questions"; readonly answers: QuestionsAnswer }
const askAnswer = z.union([
  replyAnswer,
  z.strictObject({ type: z.literal("questions"), answers: questionsAnswer }),
])

/** What the person chose in answering an ask, as it reaches the agent. */
type Choice = {
  readonly option?: string
  readonly action?: string
  readonly answers?: QuestionAnswers
}
export type QuestionAnswers = NonNullable<NonNullable<Message["response"]>["answers"]>
type AskQuestions = Extract<AgentAsk["shape"], { type: "questions" }>["questions"]

/**
 * A questions ask's answers as the agent reads them, one per question in its order: the labels
 * of the options picked, in the order offered, and the person's own words. Each question needs
 * one or the other, and only a question that takes several takes more than one option.
 */
const questionAnswers = (questions: AskQuestions, given: QuestionsAnswer): QuestionAnswers => {
  if (given.length !== questions.length)
    throw new DomainError("ANSWER_FAILED", "Answer every question.")
  return questions.map((each, at) => {
    const { options, text } = given[at]!
    const picked = [...new Set(options)].toSorted((a, b) => a - b)
    if (picked.some((index) => !each.options[index]))
      throw new DomainError("ANSWER_FAILED", "Choose among each question's own options.")
    if (!each.multiSelect && picked.length > 1)
      throw new DomainError("ANSWER_FAILED", "Choose one option for each question that takes one.")
    const words = cleanText(text).trim()
    if (picked.length === 0 && !words)
      throw new DomainError("ANSWER_FAILED", "Answer every question.")
    return {
      question: each.question,
      ...(each.header !== null && { header: each.header }),
      picked: picked.map((index) => each.options[index]!.label),
      ...(words && { text: words }),
    }
  })
}

/**
 * What the person's answer to `ask` makes: `words` as the Inbox keeps it, the reply's own
 * `text` and the `choice` they made, which reach the agent, and `own`, every word of theirs,
 * which the runner records as what they said. A questions ask keeps each question's words with
 * its answer, so its reply has none of its own.
 */
const replyOf = (
  ask: AgentAsk,
  answer: AskAnswer,
): {
  readonly words: string
  readonly text: string
  readonly choice: Choice
  readonly own: string
} => {
  if (answer.type === "done") {
    if (ask.shape.type !== "action")
      throw new DomainError("ANSWER_FAILED", "This entry has no action to mark done.")
    const label = ask.shape.doneLabel
    return { words: label, text: "", choice: { action: label }, own: "" }
  }
  if (answer.type === "questions") {
    if (ask.shape.type !== "questions")
      throw new DomainError("ANSWER_FAILED", "This entry has no questions to answer.")
    const answers = questionAnswers(ask.shape.questions, answer.answers)
    const words = answers
      .map(
        (each) =>
          `${each.header ?? each.question}: ${[...each.picked, ...(each.text ? [each.text] : [])].join(", ")}`,
      )
      .join("; ")
    const own = answers.flatMap((each) => (each.text ? [each.text] : [])).join("\n\n")
    return { words, text: "", choice: { answers }, own }
  }
  const picked = answer.option
  if (picked !== null && (ask.shape.type !== "options" || !ask.shape.options[picked]))
    throw new DomainError("ANSWER_FAILED", "Choose one of the listed options.")
  const label =
    picked !== null && ask.shape.type === "options" ? ask.shape.options[picked]!.label : ""
  const text = answer.text.trim()
  if (!text && !label)
    throw new DomainError("ANSWER_FAILED", "Write an answer or choose an option.")
  return {
    words: [label, text].filter(Boolean).join(": "),
    text,
    choice: label ? { option: label } : {},
    own: text,
  }
}

/** The room an answer to several questions keeps for the person's own words, in bytes. */
const wordsRoom = 1024

/**
 * Whether the person's answers to these questions reach the agent whatever they pick: the
 * delivery that quotes every question with every option picked leaves `wordsRoom` for their
 * words under a delivery's limit.
 */
const answersFit = (asked: string, questions: AskQuestions): boolean => {
  const fullest: Message = {
    id: "m-fullest",
    projectId: "project",
    thread: "t-fullest",
    hop: 2,
    from: personSender,
    to: { terminalId: "terminal", handle: "handle", agent: "claude", sessionId: "session" },
    text: "",
    sentAt: 0,
    state: "queued",
    deliveredAt: null,
    notified: true,
    stopped: false,
    fromLead: false,
    toLead: false,
    response: {
      askId: randomUUID(),
      subject: asked,
      answers: questions.map((each) => ({
        question: each.question,
        ...(each.header !== null && { header: each.header }),
        picked: each.options.map(({ label }) => label),
      })),
    },
  }
  return deliveredBytes(fullest) + wordsRoom <= maxDeliveryBytes
}

const maxOpenAsks = 50
const maxUnreadTells = 50
/** Unread finished turns kept per terminal: the oldest goes at the 51st. */
export const maxUnreadTurns = 50
export const maxResolvedEntries = 100
export const askSweepMs = 60_000
/** How often the report log is checked for rows nothing holds any more. */
const logSweepEveryMs = 60 * 60_000
/**
 * How long after a runner starts an open ask waits for its terminal's session to come back
 * before it ends: a restored terminal resumes its agent and binds the session again within
 * seconds, or never. An ask it ended reopens if that session binds after all.
 */
const askResumeGraceMs = 120_000

const isTurn = (entry: StoredEntry): boolean => entry.content.kind === "turn"

const noticedSubjects = 5

/**
 * Novadeck's notice to an agent whose open asks it took out of the person's Inbox because
 * the person wrote to it in its terminal: one paragraph, in the voice of Novadeck's other
 * notices. The subjects are the agent's own words, shortened and quoted.
 */
export const withdrawnNotice = (subjects: readonly string[]): string => {
  const named = subjects.map((each) => JSON.stringify(shorten(each, 80)))
  const one = subjects.length === 1
  return noticeText("Inbox", {
    facts:
      "The user wrote to you, " +
      `so Novadeck took your open ${one ? "ask" : "asks"} out of their Inbox: ` +
      `${firstFew(named, noticedSubjects)}. ` +
      `${one ? "The ask is" : "The asks are"} closed and can no longer be answered in the Inbox.`,
    actions: [
      `Where their message leaves open something ${one ? "that ask" : "those asks"} asked, and ` +
        "your turn ends waiting on it, ask it again as before: in your reply, with an ask as its " +
        "copy, never mentioning the Inbox.",
    ],
  })
}

/**
 * Novadeck's quiet notice to an agent whose open asks the person dismissed from their
 * Inbox without answering: printed beside the agent's next hook answer, waking nothing.
 */
export const dismissedNotice = (
  asks: readonly { readonly subject: string; readonly action: string }[],
): string => {
  const list = firstFew(
    asks.map((each) => JSON.stringify(shorten(each.subject, 80))),
    noticedSubjects,
  )
  const one = asks.length === 1
  const head = "The user dismissed "
  const acts = asks.filter((each) => each.action === "action").length
  if (acts === asks.length)
    return noticeText("Inbox", {
      facts:
        `${head}your ${one ? "ask" : "asks"} ${list} from their Inbox without doing ` +
        `${one ? "it" : "them"}.`,
    })
  const options = asks.some((each) => each.action === "options")
  return noticeText("Inbox", {
    facts:
      `${head}your ${one ? "ask" : "asks"} ${list} from their Inbox without answering ` +
      `${one ? "it" : "them"}. That is no answer` +
      (options ? ". The user chose none of the options" : "") +
      ".",
  })
}

export class Inbox {
  private readonly byTerminal = new Map<string, Map<string, StoredEntry>>()
  private readonly open = new Map<string, StoredEntry>()
  private readonly texts = new Map<string, string>()
  private readonly sent = new Map<string, readonly number[]>()
  /** Terminals whose root is a guess, with when the guessing began. */
  private readonly guesses = new Map<string, number>()
  private readonly sweeper: ReturnType<typeof setInterval> | undefined
  private readonly entries = new Map<string, StoredEntry>()
  /**
   * What the agent sessions reported and how their turns ended, which the person's reading
   * of the Inbox's entries and the day's passing leave: see `ReportLog`.
   */
  private readonly log: ReportLog
  /** When the log was last swept for rows nothing holds any more. */
  private sweptAt = -Infinity
  private sweepQueued = false
  private readonly readers = new Set<Latest<InboxEntry[]>>()
  /** Since when each terminal with open asks has had no agent bound (from the runner's start). */
  private readonly unbound = new Map<string, number>()
  /** The asks the person dismissed that their terminal's agent session is yet to be told of. */
  private readonly dismissals = new Map<
    string,
    {
      readonly agent: string
      readonly sessionId: string
      readonly asks: { readonly subject: string; readonly action: string }[]
    }
  >()
  private readonly resumeGraceMs: number
  private readonly logSweepMs: number
  /** Made, so read: until then a change has no one to tell, and the host may not be whole. */
  private made = false
  private closed = false
  constructor(
    private readonly host: Host,
    private readonly records: InboxRecords = memoryInbox(),
    private readonly now = Date.now,
    {
      sweepMs = askSweepMs,
      resumeGraceMs = askResumeGraceMs,
      logSweepMs = logSweepEveryMs,
    }: {
      readonly sweepMs?: number
      readonly resumeGraceMs?: number
      readonly logSweepMs?: number
    } = {},
  ) {
    this.resumeGraceMs = resumeGraceMs
    this.logSweepMs = logSweepMs
    // An entry stored before the wire's rules tightened would fail every listing it is in,
    // so one the wire refuses now is dropped, not kept.
    const stale: string[] = []
    let stored: readonly StoredEntry[] = []
    let logged: readonly LoggedReport[] = []
    this.save(() => {
      stored = records.entries()
      logged = records.reports()
    })
    // A newer build's harness is out of the log as it is out of the Inbox, and stays stored.
    this.log = new ReportLog(logged.filter((row) => isAgentName(row.agent)))
    for (const entry of stored) {
      // A newer build's harness this one doesn't know: its entries stay in the records for
      // that build, and out of this one's Inbox, whose listing would fail on them.
      if (!isAgentName(entry?.agent)) continue
      if (entry.content?.kind === "turn") {
        // Clamped in memory only: a newer runner's fields stay in the records until the
        // entry is next amended.
        const content = clampedTurn(entry.content)
        if (!content) stale.push(entry.id)
        else this.keep({ ...entry, state: "open" as const, content })
      } else if (inboxContent.safeParse(entry?.content).success) this.keep(entry)
      else if (entry?.id) stale.push(entry.id)
    }
    if (stale.length > 0) this.save(() => records.removeEntries(stale))
    // What the first prune lets go it tells no one, and a failure of it waits for the sweep:
    // the runner is still starting, and must start.
    this.maintain()
    this.made = true
    if (sweepMs > 0) {
      this.sweeper = setInterval(() => {
        try {
          this.prune()
          if (this.now() - this.sweptAt >= this.logSweepMs) this.sweepLog()
        } catch (error) {
          log.error("inbox.prune-failed", "Novadeck could not prune its Inbox history", {
            err: error,
          })
        }
      }, sweepMs)
      this.sweeper.unref()
    }
  }

  call(
    terminalId: string,
    kind: "ask" | "tell" | "done",
    request: unknown,
  ): { ok: true; id: string; withdrawn?: true } | { ok: false; reason: string } {
    if (this.closed) return failure(new Error("Novadeck is stopping."))
    const owner = this.host.owner(terminalId)
    if (!owner)
      return failure(
        new Error(
          "Your agent session has not bound in this terminal yet, so an answer could not reach you.",
        ),
      )
    try {
      const asked = kind === "ask" ? askOrWithdrawal(request) : { ask: request }
      if ("withdraw" in asked) {
        const entry = this.entries.get(asked.withdraw)
        const mine =
          entry !== undefined &&
          entry.terminalId === terminalId &&
          same(entry, owner) &&
          entry.content.kind === "ask"
        // An ask the person already dismissed is withdrawn quietly: nothing changes.
        if (mine && entry.state === "withdrawn" && entry.cause === "dismissed")
          return { ok: true, id: entry.id, withdrawn: true }
        if (!mine)
          throw new Error(
            "No ask in your session has that id. Only an ask made with this tool can be withdrawn, by the id it returned: a question you asked with your harness's own tool is not one, and Novadeck clears it itself.",
          )
        if (entry.state !== "open") throw new Error("That ask is no longer open in your session.")
        this.put({ ...entry, state: "withdrawn", cause: "withdrawn" })
        this.maintain(terminalId)
        return { ok: true, id: entry.id, withdrawn: true }
      }
      const content =
        kind === "tell"
          ? { kind: "tell" as const, ...tellRequest.parse(request) }
          : kind === "done"
            ? { kind: "done" as const, ...doneRequest.parse(request) }
            : (() => {
                const read = askRequest.parse(asked.ask)
                const choice = read.shape ?? { type: "text" as const }
                const normalized =
                  choice.type === "options"
                    ? {
                        ...choice,
                        recommend: choice.recommend ?? null,
                        options: choice.options.map((each) => ({
                          ...each,
                          summary: each.summary ?? null,
                          details: each.details ?? null,
                          code: each.code ?? null,
                        })),
                      }
                    : choice.type === "action"
                      ? {
                          type: "action" as const,
                          command: choice.command,
                          directory: choice.directory ?? null,
                          doneLabel: choice.done_label,
                        }
                      : choice.type === "questions"
                        ? {
                            type: "questions" as const,
                            questions: choice.questions.map((each) => ({
                              header: each.header ?? null,
                              question: each.question,
                              options: each.options.map(({ label, summary }) => ({
                                label,
                                summary: summary ?? null,
                              })),
                              multiSelect: each.multi_select ?? false,
                              recommend: each.recommend ?? null,
                            })),
                          }
                        : choice
                return {
                  kind: "ask" as const,
                  ask: agentAsk.parse({
                    subject: read.subject,
                    body: read.body,
                    details: read.details ?? null,
                    hardToUndo: read.hard_to_undo ?? null,
                    shape: normalized,
                  }),
                }
              })()
      if (
        content.kind === "ask" &&
        content.ask.shape.type === "questions" &&
        !answersFit(content.ask.subject, content.ask.shape.questions)
      )
        throw new Error(
          "These questions and their options are too long for the user's answers to reach you, " +
            "as each answer quotes them. Shorten them.",
        )
      if (byteLength(JSON.stringify(content)) > 32_768)
        throw new Error(
          "This Inbox item is over 32 KB. Shorten its details or put longer content in a file.",
        )
      const existing = this.byTerminal.get(terminalId)
      // A tentative root can still be corrected back to an earlier session.
      if (!this.guesses.has(terminalId))
        for (const entry of existing?.values() ?? [])
          if (entry.content.kind === "ask" && entry.state === "open" && !same(entry, owner))
            this.put({ ...entry, state: "gone" })
      const open = [...(existing?.values() ?? [])].filter(
        (each) =>
          each.state === "open" &&
          each.content.kind === kind &&
          (kind !== "ask" || same(each, owner)),
      )
      const cap = kind === "ask" ? maxOpenAsks : maxUnreadTells
      if (open.length >= cap)
        throw new Error(
          kind === "ask"
            ? "You already have 50 open asks in this session. Withdraw one before adding another."
            : "You already have 50 unread updates. Wait for the user to read them before adding another.",
        )
      const at = this.now()
      const times = allowSend(this.sent.get(terminalId) ?? [], at, rates.sender)
      if (!times)
        throw new Error(
          `An agent may create ${rates.sender} Inbox asks or updates a minute. Withdrawals are still available; try again shortly.`,
        )
      const entry: StoredEntry = { id: randomUUID(), ...owner, at, content, state: "open" }
      // The first save of a new ask is not best effort: the agent is told if it can't be kept.
      this.put(entry, false, reportOf(entry))
      this.sent.set(terminalId, times)
      this.maintain(terminalId)
      return { ok: true, id: entry.id }
    } catch (error) {
      return failure(error)
    }
  }

  list(): InboxEntry[] {
    const exists = this.existence()
    const open: InboxEntry[] = [...this.open.values()]
      .filter(
        (each) =>
          each.state === "open" &&
          (each.content.kind === "ask"
            ? same(each, this.host.owner(each.terminalId))
            : exists(each.terminalId)),
      )
      .map(({ state: _state, ...entry }) => entry)
    // The latest resolved asks and tells, as the Inbox lists them as its history, whether or not
    // their terminal is still there: all but an ask its agent withdrew, whose row is gone, and
    // one the person cleared in an older build.
    const resolved = [...this.entries.values()]
      .flatMap((each) => {
        const how = this.resolution(each)
        return how ? [{ entry: each, how }] : []
      })
      .toSorted((a, b) => (b.entry.settledAt ?? b.entry.at) - (a.entry.settledAt ?? a.entry.at))
      .slice(0, maxInboxResolved)
      .map(({ entry, how }) => {
        const { state: _state, cause: _cause, settledAt, lapsed: _lapsed, answer, ...rest } = entry
        return {
          ...rest,
          settled: { how, at: settledAt ?? entry.at, ...(answer !== undefined && { answer }) },
        }
      })
    return [...open, ...resolved]
  }

  /** How a resolved ask, tell or done ended as the Inbox says it; none for what it doesn't list. */
  private resolution(entry: StoredEntry): NonNullable<InboxEntry["settled"]>["how"] | undefined {
    if (entry.content.kind === "turn" || entry.cleared) return undefined
    if (entry.state === "answered") return "answered"
    if (entry.state === "read") return "read"
    if (entry.state === "gone") return "ended"
    if (entry.state === "withdrawn" && (entry.cause === "dismissed" || entry.cause === "replied"))
      return entry.cause
    return undefined
  }

  /**
   * The person dismisses an open ask without answering it: it stays listed, resolved, and
   * its agent is told at its next hook (see `dismissed`). Anything but an open ask of the
   * terminal's bound session is NOT_FOUND.
   */
  dismiss(id: string): void {
    if (this.closed) throw new DomainError("CLOSING")
    const entry = this.entries.get(id)
    const owner = entry ? this.host.owner(entry.terminalId) : undefined
    if (
      !entry ||
      entry.state !== "open" ||
      entry.content.kind !== "ask" ||
      !owner ||
      !same(entry, owner)
    )
      throw new DomainError("NOT_FOUND", "This entry isn't open.")
    this.put({ ...entry, state: "withdrawn", cause: "dismissed" })
    const queued = this.dismissals.get(entry.terminalId)
    const note = { subject: entry.content.ask.subject, action: entry.content.ask.shape.type }
    if (queued && queued.agent === owner.agent && queued.sessionId === owner.sessionId)
      queued.asks.push(note)
    else
      this.dismissals.set(entry.terminalId, {
        agent: owner.agent,
        sessionId: owner.sessionId,
        asks: [note],
      })
    this.maintain(entry.terminalId)
  }

  /**
   * When the agent session first reported to the runner, as its report log keeps it, or
   * undefined when it never did (or its rows are gone): a session resumed in another
   * terminal, or after another one in the same, began then, not when it resumed.
   */
  firstReported(agent: string, sessionId: string): number | undefined {
    return this.log.of(agent, sessionId)[0]?.at
  }

  /**
   * The notice for an agent session of the asks the person dismissed since its last hook, or
   * undefined when none. Asks of a session other than `agent`'s `sessionId` are dropped
   * unspoken: a new session is never told of an old one's.
   */
  dismissed(terminalId: string, agent: string, sessionId: string): string | undefined {
    const queued = this.dismissals.get(terminalId)
    if (!queued) return undefined
    // While the terminal's session is only a guess, a hook of another one may be the guess's:
    // the notice waits for the session it is for.
    if (this.guesses.has(terminalId) && queued.sessionId !== sessionId) return undefined
    this.dismissals.delete(terminalId)
    if (queued.agent !== agent || queued.sessionId !== sessionId) return undefined
    return dismissedNotice(queued.asks)
  }

  /**
   * Answers an open ask. What comes back is the terminal it was for and the words the person
   * wrote in their own answer (none for a chosen option alone): the runner's own record of what
   * they said, never an option's label, which the agent wrote.
   */
  answer(id: string, input: AskAnswer): { readonly terminalId: string; readonly text: string } {
    if (this.closed) throw new DomainError("CLOSING")
    const entry = this.entries.get(id)
    if (
      !entry ||
      entry.state !== "open" ||
      entry.content.kind !== "ask" ||
      !same(entry, this.host.owner(entry.terminalId))
    )
      throw new DomainError("CONFLICT", "Its agent is no longer waiting on this entry.")
    const parsed = askAnswer.safeParse(input)
    if (!parsed.success)
      throw new DomainError("ANSWER_FAILED", "That answer doesn't fit this entry.")
    const { ask } = entry.content
    const { words, text, choice, own } = replyOf(ask, parsed.data)
    const answered: StoredEntry = {
      ...entry,
      state: "answered",
      settledAt: this.now(),
      ...(words && { answer: words }),
    }
    this.host.reply(
      entry.terminalId,
      entry.id,
      ask.subject,
      text,
      (message) => {
        // Atomic with the person's reply: a failure refuses the answer, retryable.
        this.records.answerEntry(answered, message)
        this.keep(answered)
      },
      choice,
    )
    this.changed(entry.terminalId)
    this.maintain(entry.terminalId)
    return { terminalId: entry.terminalId, text: own }
  }

  read(ids: readonly string[]): void {
    if (this.closed) throw new DomainError("CLOSING")
    const turns: StoredEntry[] = []
    const tells: StoredEntry[] = []
    const at = this.now()
    for (const id of new Set(ids)) {
      const entry = this.entries.get(id)
      if (entry?.state !== "open") continue
      if (entry.content.kind === "turn") turns.push(entry)
      else if (entry.content.kind === "tell" || entry.content.kind === "done")
        tells.push({ ...entry, state: "read", settledAt: at })
    }
    // A read of many is one removal, one save and one listing; a tell stays as history.
    if (turns.length > 0) this.save(() => this.records.removeEntries(turns.map(({ id }) => id)))
    if (tells.length > 0) this.save(() => this.records.saveEntries(tells))
    this.forgetTurns(turns)
    for (const entry of tells) this.keep(entry)
    for (const terminalId of new Set(tells.map((entry) => entry.terminalId)))
      this.host.changed(terminalId)
    if (turns.length > 0 || tells.length > 0) this.publish()
    this.maintain()
  }

  /**
   * Stores the finished turn that ended at `at` as an entry of `owner`'s terminal, or
   * updates the one stored for that end. `owner` is whose it was when the end was seen.
   * Nothing once closed. The terminal's 51st unread turn removes its oldest.
   */
  recordTurn(owner: Owner, at: number, fields: TurnFields, from: number | null = null): void {
    if (this.closed) return
    if (this.turnAt(owner.terminalId, at)) {
      this.amendTurn(owner.terminalId, at, fields)
      return
    }
    const entry: StoredEntry = {
      id: randomUUID(),
      ...owner,
      at,
      content: { kind: "turn", ...fields },
      state: "open",
    }
    // The log holds one row for an end, though the entry it was made with may be read and
    // gone: the new one takes its place, keeping the start where this one doesn't know it.
    const old = this.log.turnAt(owner.terminalId, at)
    const made = reportOf(entry, from ?? old?.from ?? null)
    const write = { ...made, row: { ...made.row, id: old?.id ?? made.row.id } }
    this.save(() => this.records.saveEntry(entry, write))
    this.keep(entry)
    this.logged(write.row)
    const unread = [...(this.byTerminal.get(owner.terminalId)?.values() ?? [])]
      .filter(isTurn)
      .toSorted((a, b) => a.at - b.at)
    const excess = unread.slice(0, Math.max(0, unread.length - maxUnreadTurns))
    if (excess.length > 0) {
      log.warn("inbox.turns-capped", "Novadeck dropped the oldest unread turns of a terminal", {
        data: { count: excess.length },
      })
      this.save(() => this.records.removeEntries(excess.map(({ id }) => id)))
      this.forgetTurns(excess)
    }
    this.publish()
  }

  /**
   * Changes the turn that ended at `at` to `fields`, or removes it for null (the end turned
   * out otherwise): its entry, if still stored, and its row in the log, which the person's
   * reading of the entry leaves.
   */
  amendTurn(terminalId: string, at: number, fields: TurnFields | null): void {
    if (this.closed) return
    const entry = this.turnAt(terminalId, at)
    const row = this.log.turnAt(terminalId, at)
    if (!fields) {
      if (!entry && !row) return
      this.save(() => this.records.removeEntries(entry ? [entry.id] : [], row ? [row.id] : []))
      if (row) this.log.remove([row.id])
      if (entry) {
        this.forgetTurns([entry])
        this.publish()
      }
      return
    }
    const content = { kind: "turn" as const, ...fields }
    const next = entry && { ...entry, content }
    const amended = row && {
      ...row,
      outcome: fields.outcome,
      text: fields.outcome === "failed" ? fields.error : fields.reply,
    }
    const changed = {
      entry: next !== undefined && JSON.stringify(content) !== JSON.stringify(entry?.content),
      row: amended !== undefined && JSON.stringify(amended) !== JSON.stringify(row),
    }
    if (next && changed.entry)
      this.save(() =>
        changed.row && amended
          ? this.records.saveEntry(next, { row: amended, body: null })
          : this.records.saveEntry(next),
      )
    else if (amended && changed.row)
      this.save(() => this.records.saveReports([{ row: amended, body: null }]))
    if (amended && changed.row) this.log.put(amended)
    if (next && changed.entry) {
      this.keep(next)
      this.publish()
    }
  }

  /**
   * The person wrote to the terminal's agent in its terminal, in a turn that started at
   * `before`: the session's open asks made earlier, which `withdrawReplied` would take out
   * (tells, done entries and turn entries stay), and the notice naming them for the agent. Nothing
   * changes; undefined when none is open.
   */
  withdrawable(
    terminalId: string,
    before: number,
  ): { readonly asks: readonly string[]; readonly notice: string } | undefined {
    if (this.closed) return undefined
    const owner = this.host.owner(terminalId)
    const taken = [...(this.byTerminal.get(terminalId)?.values() ?? [])]
      .filter(
        (entry) =>
          entry.state === "open" &&
          entry.content.kind === "ask" &&
          same(entry, owner) &&
          entry.at < before,
      )
      .toSorted((a, b) => a.at - b.at)
    if (taken.length === 0) return undefined
    const subjects = taken.flatMap((entry) =>
      entry.content.kind === "ask" ? [entry.content.ask.subject] : [],
    )
    return { asks: taken.map((entry) => entry.id), notice: withdrawnNotice(subjects) }
  }

  /**
   * The agent was told (see `withdrawable`) that the person's prompt took these asks out:
   * those still open in its session are withdrawn as replied, as the agent's own withdrawal
   * does. Any since answered, dismissed, withdrawn or from another session stay as they are.
   */
  withdrawReplied(terminalId: string, ids: readonly string[]): void {
    if (this.closed) return
    const owner = this.host.owner(terminalId)
    let count = 0
    for (const id of ids) {
      const entry = this.entries.get(id)
      if (
        !entry ||
        entry.terminalId !== terminalId ||
        entry.state !== "open" ||
        entry.content.kind !== "ask" ||
        !same(entry, owner)
      )
        continue
      this.put({ ...entry, state: "withdrawn", cause: "replied" })
      count += 1
    }
    if (count === 0) return
    this.maintain(terminalId)
    log.info("inbox.withdrawn", "Novadeck took asks out of the Inbox once their agent was told", {
      data: { terminalId, count, cause: "replied" },
    })
  }

  /**
   * The latest `tell` and the latest `done` of the agent session now bound in the terminal,
   * as the report log keeps them, whether or not the Inbox still does; none of a session
   * before it, and none once closed. With no session bound (as after a runner restart, until
   * its agent binds one), those of `saved`, the session the terminal last worked with. They
   * are the session's, wherever it made them: a terminal restored from History, or a
   * session resumed in another, reads the reports it made before.
   */
  reports(terminalId: string, saved?: { agent: AgentName; sessionId: string }): Reports {
    const session = this.sessionOf(terminalId, saved)
    return session ? this.log.reports(session.agent, session.sessionId) : { tell: null, done: null }
  }

  /**
   * What the agent session now bound in the terminal (else `saved`, as `reports` reads it)
   * told the person and how its turns ended, oldest first, as `agents` and a lead's `team`
   * read it, from the report log: its `tell` and `done` reports and its asks, whatever
   * became of them, and its latest finished turns, which the person's read of their rows
   * leaves. A report's body is read from the store only with `bodies`, which `team` quotes.
   */
  happenings(
    terminalId: string,
    saved?: { agent: AgentName; sessionId: string },
    bodies = false,
  ): Happening[] {
    const session = this.sessionOf(terminalId, saved)
    if (!session) return []
    return this.log
      .happenings(
        session.agent,
        session.sessionId,
        bodies ? (id) => this.readBodies([id]).get(id) ?? "" : undefined,
      )
      .map((happening) =>
        happening.kind === "asked" && happening.id !== undefined
          ? { ...happening, open: this.open.get(happening.id)?.state === "open" }
          : happening,
      )
  }

  /** Whether the terminal has an ask open, waiting for the person's answer. */
  hasOpenAsk(terminalId: string): boolean {
    return this.openAsks(terminalId) > 0
  }

  /** How many of the terminal's asks are open, waiting for the person's answer. */
  openAsks(terminalId: string): number {
    let open = 0
    for (const entry of this.byTerminal.get(terminalId)?.values() ?? [])
      if (entry.state === "open" && entry.content.kind === "ask") open += 1
    return open
  }

  /** When the newest finished turn the terminal has stored ended, if it has one. */
  lastTurnAt(terminalId: string): number | null {
    let at: number | null = null
    for (const entry of this.byTerminal.get(terminalId)?.values() ?? [])
      if (isTurn(entry) && (at === null || entry.at > at)) at = entry.at
    return at
  }

  /** Whether a finished turn of the terminal may be stored: Inbox is open and the terminal exists. */
  accepts(terminalId: string): boolean {
    return !this.closed && this.host.exists(terminalId)
  }

  rooted(terminalId: string, changes: readonly RootChange[]): void {
    if (this.closed) return
    for (const change of changes) {
      const guessedAt = this.guesses.get(terminalId)
      if (change.type === "new" ? change.guess : change.type === "corrected" && !change.confirmed)
        this.guesses.set(terminalId, guessedAt ?? this.now())
      else this.guesses.delete(terminalId)
      if (change.type === "corrected" && change.from !== change.root.sessionId) {
        const open = [...(this.byTerminal.get(terminalId)?.values() ?? [])].filter(
          (entry) =>
            entry.state === "open" &&
            entry.content.kind === "ask" &&
            entry.agent === change.root.agent,
        )
        // An ask dismissed under the guessed session stays quietly withdrawable by the
        // corrected one.
        const moved = new Set<string>()
        for (const entry of this.byTerminal.get(terminalId)?.values() ?? [])
          if (
            entry.state === "withdrawn" &&
            entry.cause === "dismissed" &&
            entry.content.kind === "ask" &&
            entry.agent === change.root.agent &&
            entry.sessionId === change.from
          ) {
            this.put({ ...entry, sessionId: change.root.sessionId })
            moved.add(entry.id)
          }
        // A dismissal noticed under the guessed session is the corrected one's to be told.
        const queued = this.dismissals.get(terminalId)
        if (queued && queued.agent === change.root.agent && queued.sessionId === change.from)
          this.dismissals.set(terminalId, { ...queued, sessionId: change.root.sessionId })
        const existing = open.filter((entry) => entry.sessionId === change.root.sessionId).length
        const tentative = open
          .filter((entry) => entry.sessionId === change.from)
          .toSorted((a, b) => a.at - b.at)
        const remaining = Math.max(0, maxOpenAsks - existing)
        for (const [index, entry] of tentative.entries()) {
          this.put(
            index < remaining
              ? { ...entry, sessionId: change.root.sessionId }
              : { ...entry, state: "gone" },
          )
          if (index < remaining) moved.add(entry.id)
        }
        // The reports made while the guess stood were the corrected session's, as other
        // agents read them; those the guessed session made before were its own.
        for (const entry of this.byTerminal.get(terminalId)?.values() ?? [])
          if (
            (entry.content.kind === "tell" || entry.content.kind === "done") &&
            entry.agent === change.root.agent &&
            entry.sessionId === change.from &&
            guessedAt !== undefined &&
            entry.at >= guessedAt
          )
            this.put({ ...entry, sessionId: change.root.sessionId })
        // The log follows, row by row: the asks moved above, and the asks, reports and
        // turns made while the guess stood, whether or not the Inbox still holds them or
        // the ask was answered, withdrawn or gone since.
        const rows = this.log.rekey(
          (row) =>
            row.terminalId === terminalId &&
            row.agent === change.root.agent &&
            row.sessionId === change.from &&
            (moved.has(row.id) || (guessedAt !== undefined && row.at >= guessedAt)),
          change.root.sessionId,
        )
        if (rows.length > 0) {
          this.save(() => this.records.saveReports(rows.map((row) => ({ row, body: null }))))
          this.trim({ agent: change.root.agent, sessionId: change.root.sessionId })
        }
      }
    }
    if (this.guesses.has(terminalId)) {
      this.changed(terminalId)
      return
    }
    this.reconcile(terminalId)
  }

  /**
   * The terminal moved to another Novadeck session, maybe with another handle: its entries
   * follow it, so its asks stay answerable and its rows show where it is now.
   */
  moved(terminalId: string, workspaceSessionId: string, handle: string): void {
    if (this.closed) return
    for (const entry of this.byTerminal.get(terminalId)?.values() ?? [])
      if (entry.workspaceSessionId !== workspaceSessionId || entry.handle !== handle)
        this.put({ ...entry, workspaceSessionId, handle })
    this.reconcile(terminalId)
  }

  reconcile(terminalId: string): void {
    if (this.closed) return
    const owner = this.host.owner(terminalId)
    if (!owner) this.guesses.delete(terminalId)
    const exists = this.existence()
    if (!exists(terminalId)) {
      this.dismissals.delete(terminalId)
      const turns = [...(this.byTerminal.get(terminalId)?.values() ?? [])].filter(isTurn)
      if (turns.length > 0) this.save(() => this.records.removeEntries(turns.map(({ id }) => id)))
      this.forgetTurns(turns)
      // Its reports stay in the log only where History keeps the terminal (or a session of
      // it is held), and go at its close otherwise: judged once the close is over, as it
      // is still going on here.
      this.sweepSoon()
    }
    for (const entry of this.byTerminal.get(terminalId)?.values() ?? []) {
      if (entry.content.kind === "turn") continue
      // The session an ask lapsed for is back: it is answerable again, as it was.
      if (entry.state === "gone" && entry.lapsed && same(entry, owner)) {
        const { settledAt: _settledAt, lapsed: _lapsed, ...reopened } = entry
        this.put({ ...reopened, state: "open" })
        continue
      }
      if (
        entry.terminalId === terminalId &&
        entry.state === "open" &&
        (entry.content.kind === "ask"
          ? !same(entry, owner) && (!owner || !this.guesses.has(terminalId))
          : !exists(terminalId))
      )
        this.put({ ...entry, state: "gone" })
    }
    this.changed(terminalId)
    this.maintain(terminalId)
  }

  history(terminalId: string, listing: TerminalMessages): TerminalMessages {
    const entries = this.byTerminal.get(terminalId)?.values() ?? []
    const threads = new Map(listing.threads.map((thread) => [thread.id, thread]))
    for (const entry of entries) {
      const content = entry.content
      // Finished turns are not messages.
      if (content.kind === "turn") continue
      const thread = `t-${entry.id.replaceAll("-", "")}`
      const known = threads.get(thread)
      let text = this.texts.get(entry.id)
      if (text === undefined) {
        text =
          content.kind === "ask" ? askText(content.ask) : `${content.subject}\n\n${content.body}`
        this.texts.set(entry.id, text)
      }
      const reply =
        known?.messages.find((message) => message.inbox === "answer") ??
        this.host.replyState(entry.id)
      const inboxState =
        entry.state === "answered" && reply?.state === "gone" && reply.deliveredAt === null
          ? ("undelivered" as const)
          : entry.state === "withdrawn" && entry.cause === "dismissed"
            ? ("dismissed" as const)
            : entry.state
      const trace = {
        id: `m-${entry.id.replaceAll("-", "")}`,
        thread,
        hop: 1,
        from: {
          kind: "agent" as const,
          terminalId: entry.terminalId,
          handle: entry.handle,
          agent: entry.agent,
        },
        to: { kind: "person" as const },
        text,
        sentAt: entry.at,
        state: "delivered" as const,
        held: null,
        deliveredAt: entry.at,
        inbox: content.kind,
        inboxState,
      }
      const messages = [trace, ...(known?.messages ?? [])]
      const listed = {
        id: thread,
        peer: { kind: "person" as const },
        hops: messages.length,
        idle: 0,
        held: false,
        heldFor: null,
        stopped: false,
        messages,
      }
      threads.set(thread, listed)
    }
    return {
      ...listing,
      threads: [...threads.values()]
        .toSorted((a, b) => (b.messages.at(-1)?.sentAt ?? 0) - (a.messages.at(-1)?.sentAt ?? 0))
        .slice(0, 1000),
    }
  }

  forgetProject(projectId: string): void {
    const gone = [...this.entries.values()].filter((each) => each.projectId === projectId)
    const terminals = new Set(gone.map((entry) => entry.terminalId))
    for (const id of this.guesses.keys()) {
      const owner = this.host.owner(id)
      if (!owner || owner.projectId === projectId || terminals.has(id)) this.guesses.delete(id)
    }
    for (const id of terminals) this.dismissals.delete(id)
    const reports = this.log.forgetProject(projectId)
    if (reports.length > 0) this.save(() => this.records.removeReports(reports))
    this.remove(gone)
  }

  prune(terminalId?: string): void {
    if (this.closed) return
    const at = this.now()
    const gone: StoredEntry[] = []
    const groups = terminalId
      ? [...this.byTerminal].filter(([id]) => id === terminalId)
      : [...this.byTerminal]
    this.abandon(groups, at)
    const exists = this.existence()
    for (const [, entries] of groups) {
      const resolved = [...entries.values()]
        .filter((entry) => entry.state !== "open")
        .map((entry) => {
          const reply = this.host.replyState(entry.id)
          return {
            entry,
            reply,
            at: Math.max(
              entry.settledAt ?? entry.at,
              reply?.deliveredAt ?? 0,
              reply?.response?.goneAt ?? 0,
            ),
          }
        })
        .toSorted((a, b) => a.at - b.at)
      const eligible = resolved.filter(({ reply }) => !reply || !undelivered(reply))
      const expired = eligible.filter((candidate) => at - candidate.at >= retentionMs)
      const ids = new Set(expired.map(({ entry }) => entry.id))
      const excess = Math.max(0, resolved.length - ids.size - maxResolvedEntries)
      for (const { entry } of eligible
        .filter((candidate) => !ids.has(candidate.entry.id))
        .slice(0, excess))
        ids.add(entry.id)
      for (const entry of entries.values())
        if (
          ids.has(entry.id) ||
          (!exists(entry.terminalId) &&
            at - (entry.settledAt ?? entry.at) >= retentionMs &&
            !this.host.replyState(entry.id))
        )
          gone.push(entry)
    }
    this.remove(gone)
    for (const [id, times] of this.sent) {
      const recent = recentSends(times, at)
      if (recent.length) this.sent.set(id, recent)
      else this.sent.delete(id)
    }
  }

  async *watch(signal?: AbortSignal): AsyncGenerator<InboxEntry[]> {
    const reader = new Latest<InboxEntry[]>()
    this.readers.add(reader)
    reader.push(this.list())
    const abort = () => reader.finish()
    signal?.addEventListener("abort", abort, { once: true })
    if (this.closed || signal?.aborted) reader.finish()
    try {
      while (true) {
        // eslint-disable-next-line no-await-in-loop -- Listings are delivered in order.
        const next = await reader.next()
        if (next === undefined) return
        yield next
      }
    } finally {
      signal?.removeEventListener("abort", abort)
      reader.finish()
      this.readers.delete(reader)
    }
  }

  close(): void {
    this.closed = true
    this.guesses.clear()
    clearInterval(this.sweeper)
    for (const reader of this.readers) reader.finish()
    this.readers.clear()
  }
  /**
   * Lets go of the log rows nothing holds any more, as `host.keeps` judges them: those of a
   * terminal still open (running or asleep), or whose closed row History keeps for its 30
   * days, or of a session either holds, as a restore resumes one. Run as a terminal closes,
   * and now and then, as History's own rows pass. A row never goes for age alone; a session
   * keeps its latest few (see `ReportLog.excess`). A removed agent's rows stay, as its
   * Inbox entries do (`forgetAgent` leaves both), until nothing holds the session.
   */
  sweepLog(): void {
    if (this.closed) return
    this.sweptAt = this.now()
    try {
      const exists = this.existence()
      const keeps = this.host.keeps
        ? this.host.keeps(this.log.all())
        : (row: LoggedReport) => exists(row.terminalId)
      // What can't be told is no reason to delete: the next sweep looks again.
      if (!keeps) return
      const gone = this.log.retain(keeps)
      if (gone.length > 0) this.save(() => this.records.removeReports(gone))
    } catch (error) {
      log.error("inbox.sweep-failed", "Novadeck could not sweep its report log", { err: error })
    }
  }
  /** Sweeps once after the work in hand, however many closes ask for it before then. */
  private sweepSoon(): void {
    if (this.sweepQueued) return
    this.sweepQueued = true
    queueMicrotask(() => {
      this.sweepQueued = false
      this.sweepLog()
    })
  }
  private sessionOf(
    terminalId: string,
    saved?: { agent: AgentName; sessionId: string },
  ): { agent: AgentName; sessionId: string } | undefined {
    if (this.closed) return undefined
    return this.host.owner(terminalId) ?? saved
  }
  private readBodies(ids: readonly string[]): ReadonlyMap<string, string> {
    try {
      return this.records.reportBodies(ids)
    } catch (error) {
      log.error("inbox.read-failed", "Novadeck could not read its report bodies", { err: error })
      return new Map()
    }
  }
  /**
   * Ends the open asks of a terminal that has had no agent bound for the grace period after
   * the runner started: the session the restart left them with has not come back. They
   * reopen if it binds later (see `reconcile`); one that binds another ends them for good.
   */
  private abandon(
    groups: readonly (readonly [string, Map<string, StoredEntry>])[],
    at: number,
  ): void {
    for (const [terminalId, entries] of groups) {
      const asks = [...entries.values()].filter(
        (entry) => entry.state === "open" && entry.content.kind === "ask",
      )
      if (asks.length === 0 || this.host.owner(terminalId) || this.guesses.has(terminalId)) {
        this.unbound.delete(terminalId)
        continue
      }
      const since = this.unbound.get(terminalId) ?? at
      this.unbound.set(terminalId, since)
      if (at - since < this.resumeGraceMs) continue
      for (const entry of asks) this.put({ ...entry, state: "gone", lapsed: true })
      this.unbound.delete(terminalId)
    }
    for (const id of this.unbound.keys()) if (!this.byTerminal.has(id)) this.unbound.delete(id)
  }
  /** Writes to the records; a failure is logged, and the Inbox carries on from memory. */
  private save(work: () => void): void {
    try {
      work()
    } catch (error) {
      log.error("inbox.save-failed", "Novadeck could not save its Inbox", { err: error })
    }
  }
  private maintain(terminalId?: string): void {
    try {
      this.prune(terminalId)
    } catch (error) {
      log.error("inbox.prune-failed", "Novadeck could not prune its Inbox history", { err: error })
    }
  }
  private keep(entry: StoredEntry): void {
    this.entries.set(entry.id, entry)
    const terminal = this.byTerminal.get(entry.terminalId) ?? new Map<string, StoredEntry>()
    terminal.set(entry.id, entry)
    this.byTerminal.set(entry.terminalId, terminal)
    if (entry.state === "open") this.open.set(entry.id, entry)
    else this.open.delete(entry.id)
  }
  /** Saves the entry, with `report` if it makes a new log row, and keeps them. */
  private put(entry: StoredEntry, guarded = true, report?: LogWrite): void {
    const saved =
      entry.state !== "open" && this.entries.get(entry.id)?.state === "open"
        ? { ...entry, settledAt: this.now() }
        : entry
    if (guarded) this.save(() => this.records.saveEntry(saved, report))
    else this.records.saveEntry(saved, report)
    this.keep(saved)
    if (report) this.logged(report.row)
    this.changed(saved.terminalId)
  }
  /** Keeps a saved log row in memory, and lets its session's oldest go past what it keeps. */
  private logged(row: LoggedReport): void {
    this.log.put(row)
    this.trim(row)
  }
  private trim({ agent, sessionId }: Pick<LoggedReport, "agent" | "sessionId">): void {
    const excess = this.log.excess(agent, sessionId)
    if (excess.length === 0) return
    this.log.remove(excess)
    this.save(() => this.records.removeReports(excess))
  }
  private remove(entries: readonly StoredEntry[]): void {
    if (!entries.length) return
    const ids = entries.map((entry) => entry.id)
    this.save(() => this.records.removeEntries(ids))
    this.host.forgetReplies(ids)
    const changed = new Set<string>()
    for (const entry of entries) {
      this.entries.delete(entry.id)
      this.open.delete(entry.id)
      this.texts.delete(entry.id)
      const terminal = this.byTerminal.get(entry.terminalId)
      terminal?.delete(entry.id)
      if (!terminal?.size) this.byTerminal.delete(entry.terminalId)
      changed.add(entry.terminalId)
    }
    for (const id of changed) this.changed(id)
  }
  /** `host.exists`, looked up once per terminal for as long as the returned function is used. */
  private existence(): (terminalId: string) => boolean {
    const known = new Map<string, boolean>()
    return (terminalId) => {
      let found = known.get(terminalId)
      if (found === undefined) known.set(terminalId, (found = this.host.exists(terminalId)))
      return found
    }
  }
  private turnAt(terminalId: string, at: number): StoredEntry | undefined {
    for (const entry of this.byTerminal.get(terminalId)?.values() ?? [])
      if (entry.content.kind === "turn" && entry.at === at) return entry
    return undefined
  }
  /** Forgets turn entries already removed from the records: no message changes, they are no messages. */
  private forgetTurns(entries: readonly StoredEntry[]): void {
    for (const entry of entries) {
      this.entries.delete(entry.id)
      this.open.delete(entry.id)
      const terminal = this.byTerminal.get(entry.terminalId)
      terminal?.delete(entry.id)
      if (!terminal?.size) this.byTerminal.delete(entry.terminalId)
    }
  }
  private changed(terminalId: string): void {
    if (!this.made) return
    this.host.changed(terminalId)
    this.publish()
  }
  private publish(): void {
    if (!this.readers.size) return
    const listing = this.list()
    const key = JSON.stringify(listing)
    for (const reader of this.readers) reader.push(listing, key)
  }
}
