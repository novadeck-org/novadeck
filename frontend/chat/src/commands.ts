import {
  boxNotCleared,
  returnedBy,
  returnedByAgent,
  InDoubt,
  RingUnderWay,
  promptRef,
  questionsToSetAside,
  type ChatPrompt,
  type Conversation,
  type Conversations,
} from "@novadeck/core/conversation"
import type { BoxReturn } from "@novadeck/core/conversation"
import { shellCommand } from "@novadeck/core/conversation/prompt-refusal"
import type { TerminalKey } from "@novadeck/core/types"
import { uploadName } from "@novadeck/terminal/view"

import {
  attachmentsHold,
  chatAttachmentsOf,
  labelFor,
  releaseImages,
  setChatAttachments,
  withAttachment,
  type Attachment,
} from "./attachments"
import { withValue } from "./by-terminal"
import {
  agentDraft,
  chatDraftOf,
  joinDraft,
  mixes,
  setChatDraft,
  takenDraft,
  toldDraft,
  typedOn,
} from "./drafts"
import type { PassingState } from "./passing"
import {
  comeBack,
  gathered,
  heldImages,
  insertMarks,
  nextMark,
  splitDraft,
  withMarks,
  withMissingMarks,
  withoutMark,
} from "./placeholders"
import {
  chatReplyOf,
  replyAnswer,
  sameReply,
  setChatReply,
  type ChatReply,
  type ChatReplyTo,
} from "./replies"
import {
  chatReplySendOf,
  chatSendsOf,
  keepRecordedImages,
  keepSentImages,
  keptImageAt,
  setChatSends,
  withSend,
  type ChatSend,
  type ChatSends,
} from "./sends"
import { withShell } from "./shells"
import { answeringInTerminal } from "./shown"
import type { Chat, ChatState } from "./state"

// What the chat does with its words, over the chat's own store.
export type ChatCommands = {
  // Keeps what the person has typed in the terminal's chat and not sent. An edit lets go
  // of words held from a reply whose question went: they are the person's message now.
  readonly setChatDraft: (terminalId: string, text: string, context?: string) => void
  // Adds pasted images to the terminal's draft and saves each on the agent's machine at once, so
  // they go with its next message. They show as uploading, then ready or failed. Answers why some
  // weren't added (too many for a message, or not images), or null where all were.
  // Each added image has its placeholder, `[Image #k]`, typed into the draft over `selection` (the
  // end of the draft where absent), and `caret` is where the person's caret goes, after them: null
  // where none was added.
  readonly attachChatImages: (
    key: TerminalKey,
    files: readonly File[],
    selection?: { readonly start: number; readonly end: number },
  ) => { readonly refusal: string | null; readonly caret: number | null }
  // Puts a line taken back to edit in the box ahead of what it holds: its words (with the
  // placeholders of its images) joined to the draft, the images numbered after the box's own.
  readonly restoreChat: (
    context: string,
    terminalId: string,
    words: string,
    images: readonly Attachment[],
  ) => void
  // Takes an image off the terminal's draft, and its placeholder out of the words; one still
  // uploading is dropped when it arrives.
  readonly removeChatImage: (context: string, terminalId: string, id: string) => void
  // Says whether the chat passes keys to the terminal's box, which it keeps off meanwhile, or
  // its keys are still on their way out of the box as passing ended.
  readonly setChatPassing: (terminalId: string, state: PassingState) => void
  // Adds words to the draft of the terminal in a session, on a line of their own, reading
  // the draft as it is when it changes: whatever the person typed meanwhile stays. They go
  // after it, or before a shell command, so they never become more of its lines.
  readonly appendChatDraft: (context: string, terminalId: string, words: string) => void
  // Drafts words a pane offers, after what the draft holds and never before it: once, and not
  // at all into a shell command. Says whether they are in the draft.
  readonly tellChatDraft: (context: string, terminalId: string, words: string) => boolean
  // Sends the draft's words, and its images where it is a plain message, to the terminal's
  // agent: as the answer to the question `to`
  // names, in its own field, at once, or else as a prompt, in its turn. They leave the draft
  // at once, so the box is free for the next words, whether or not the chat stays on screen.
  // A prompt goes once the one before it reached the agent's record, where the backend
  // tells (`Conversation.prompts`), else once it went. The promise resolves true once the
  // words went, and false once they came back to the box unsent, with others' that didn't go
  // or at a Stop; it rejects with why they didn't go, when they come back, before whatever
  // was typed meanwhile, with every prompt queued after them. A reply goes one at a time.
  // The images come back as the words do, and are not sent, but left in the draft, while one is
  // still uploading or has failed: it rejects, and the words stay too.
  readonly sendChat: (
    key: TerminalKey,
    text: string,
    to: ChatReply | null,
    // The images to send, where they aren't the box's: a line sent again takes its own.
    images?: readonly Attachment[],
  ) => Promise<boolean>
  // Moves what the agent's own box holds into the chat's, ahead of what's written there: a
  // paragraph of its own, or, words typed `ahead` as the agent started, the start of the same
  // run of keys as what the person typed on in the chat. Resolves whether it moved any.
  readonly takeBox: (key: TerminalKey, options?: { readonly ahead?: boolean }) => Promise<boolean>
  // Moves the chat's draft into the agent's own box, where it can go, as its terminal shows.
  readonly putDraft: (key: TerminalKey) => Promise<void>
  // Empties the agent's own box of `seen`, what the chat showed the person, gone for good, as
  // they asked. Rejects where it didn't.
  readonly clearBox: (key: TerminalKey, seen: string) => Promise<void>
  // Stops the agent's turn, as Escape in its TUI does. The prompts queued in the chat are
  // never sent after it: they come back to the box after the words the agent handed back,
  // and before what the box holds, their sends resolving false. Rejects as
  // `Conversations.interrupt` does, the queued prompts back in the box all the same. A Stop whose
  // answer the link lost (`InDoubt`) may have taken: a prompt of the chat's its receipt then
  // says it withdrew comes back to the box too, as the words the answer would have handed back.
  readonly stopChat: (key: TerminalKey) => Promise<void>
  // Sets the question the terminal's draft replies to in a session, or that it is held.
  readonly setChatReply: (context: string, terminalId: string, to: ChatReplyTo | null) => void
}

// How long a prompt sent with its receipt to follow may go without the conversation showing
// that receipt before the chat stops waiting on it, in milliseconds: the backend tells it as
// the prompt's Enter goes, so only a receipt it dropped first is never seen.
export const unseenMs = 15_000

// What a message whose answer the link lost says as it comes back to the box, its receipt not
// having shown that it went (see `InDoubt`): all that is known is that it may have.
export const inDoubtNote =
  "The connection to the runner dropped, so the agent may have received this. Look at the terminal before you send it again."

// How long a prompt waits in the queue behind rings before the person is told, in milliseconds:
// a ring takes seconds, so one that outlasts this isn't ending by itself.
export const ringWaitMs = 60_000

// How long a prompt the agent turned away for a ring waits to try again, in milliseconds: a
// line a ring left in the box can stand there with no ring under way.
export const ringRetryMs = 1_000

// How often a prompt held while its agent starts looks again whether it has, in milliseconds.
export const startLookMs = 250

// Why a reply or a shell command can't go while the box holds images.
export const replyImagesNote = "A reply can't take images. Remove them, or send them as a message."
export const shellImagesNote =
  "A shell command can't take images. Remove them, or send them as a message."

// An object URL of a pasted image for its thumbnail; empty where the page can make none.
const previewOf = (file: Blob): string =>
  typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : ""

// Puts `back`, words with the placeholders of their images, in the terminal's box ahead of what
// it holds, `join` joining them, the images numbered after the box's own: no more images than a
// message takes, those the box has no room for are let go with their placeholders, and the
// terminal is told so.
const backInBox = (
  state: ChatState,
  context: string,
  terminalId: string,
  back: { readonly text: string; readonly images: readonly Attachment[] },
  max: number,
  join: (earlier: string, later: string) => string,
  agent = false,
): Pick<ChatState, "attachments" | "imageNotes" | "drafts"> => {
  const { draft, images, over } = comeBack(
    back,
    chatDraftOf(state.drafts, context, terminalId),
    chatAttachmentsOf(state.attachments, context, terminalId),
    max,
    join,
  )
  releaseImages(over)
  return {
    drafts: setChatDraft(state.drafts, context, terminalId, draft, agent),
    attachments: setChatAttachments(state.attachments, context, terminalId, images),
    imageNotes:
      over.length > 0
        ? withValue(
            state.imageNotes,
            context,
            terminalId,
            `The box holds ${max} images at most, so ${over.length} didn't fit.`,
          )
        : state.imageNotes,
  }
}

// The receipt of a prompt, as the conversation shows it now; null where it shows none.
const receiptOf = (conversation: Conversation, ref: string): ChatPrompt | null =>
  conversation.prompts.find((prompt) => prompt.ref === ref) ?? null

// How long after the chat stops passing keys the box may still show them: the box is read at most
// every few hundred milliseconds, once its screen holds still.
const passedLingerMs = 1500

export const createChatCommands = ({
  chat,
  conversations,
  locate,
  context: currentContext,
  chatView,
  starting = () => false,
}: {
  readonly chat: Chat
  // The agents' conversations, where the backend reads them.
  readonly conversations: Conversations | undefined
  // Where the terminal is now: under `key`, or in the session of its project it moved to
  // since; null once it closed.
  readonly locate: (key: TerminalKey) => TerminalKey | null
  // The current workspace context: `${projectId}/${workspaceSessionId}`.
  readonly context: () => string
  // Whether the chat view is on, so that terminals show as chats.
  readonly chatView: () => boolean
  // Whether the terminal's agent is still starting (see `agentStarting`): its prompts wait.
  readonly starting?: (key: TerminalKey) => boolean
}): ChatCommands => {
  // A send, a Stop or a take of the box carries on with the key it began with: what it says
  // of the chat's state goes where the terminal is now, as it may have moved meanwhile, and
  // nowhere once it closed.
  const acting = () => conversations?.computerActing?.() === true
  const fromAgent = (context: string, terminalId: string) =>
    acting() || agentDraft(chat.store.getSnapshot().drafts, context, terminalId)
  const terminalOpen = (key: TerminalKey): boolean => locate(key) !== null
  // The session context a terminal's chat state is kept under, where it is now.
  const contextOf = (key: TerminalKey): string => {
    const { projectId, workspaceSessionId } = locate(key) ?? key
    return `${projectId}/${workspaceSessionId}`
  }
  // How each prompt's promise settles, by ref, while it waits in the queue or goes.
  const settles = new Map<
    string,
    { readonly resolve: (went: boolean) => void; readonly reject: (failure: unknown) => void }
  >()
  // What follows each prompt sent until its receipt says whether the record has it, by ref.
  const watches = new Map<string, () => void>()
  // The terminals a Stop is on its way to, each with the refs of the chat's prompts whose
  // receipts said they were withdrawn meanwhile: their words are what the Stop hands back, so
  // what becomes of them waits for its answer.
  const stopping = new Map<string, Set<string>>()
  // The chat's prompts on their way as a Stop's answer was lost: one its receipt says was
  // withdrawn comes back to the box, as that answer would have handed it back.
  const lostStops = new Set<string>()

  // The ids of the questions the terminal's agent asks now and waits on, which the person's
  // own Send or Stop sets aside (`questionsToSetAside`).
  const questionsAsked = (key: TerminalKey): readonly string[] =>
    questionsToSetAside(conversations!.conversation(key).getSnapshot().requests)
  const sendsOf = (key: TerminalKey) =>
    chatSendsOf(chat.store.getSnapshot().sends, contextOf(key), key.terminalId)
  // How many images a message carries, as the backend says; everything the box holds went in
  // through a backend that says.
  const most = (): number => conversations?.maxImages ?? 0
  // The attachments for images that came back out of the agent's box, by the paths they were
  // saved at: those this window sent, or one it didn't send, which has no thumbnail.
  const imagesFor = (key: TerminalKey, paths: readonly string[] | undefined): Attachment[] => {
    const own = sendsOf(key).flatMap((send) => send.images)
    return [...new Set(paths ?? [])].map(
      (path) =>
        own.find((image) => image.path === path) ??
        keptImageAt(path) ?? {
          id: promptRef(),
          n: 0,
          name: path.split(/[\\/]/).at(-1) || "image",
          preview: "",
          state: "ready",
          path,
          error: null,
        },
    )
  }
  const update = (key: TerminalKey, change: (sends: ChatSends) => ChatSends) =>
    void chat.update((state) => {
      const sends = change(state.sends)
      return sends === state.sends ? state : { ...state, sends }
    })

  // Takes the sends `taken` picks out of the terminal's queue and puts their drafts back in
  // the box, in order, ahead of whatever it holds now. Their promises resolve false, as
  // unsent, but for the one `failed` names, which rejects with why. Nothing goes back for a
  // terminal that closed meanwhile, whose draft went with it.
  const handBack = (
    key: TerminalKey,
    taken: (send: ChatSend) => boolean,
    failed?: readonly [string, unknown],
  ): void => {
    const context = contextOf(key)
    const { terminalId } = key
    const open = terminalOpen(key)
    const back = sendsOf(key).filter(taken)
    chat.update((state: ChatState) => {
      const left = chatSendsOf(state.sends, context, terminalId).filter((send) => !taken(send))
      const words = gathered(
        back.map((send) => ({ text: send.draft, images: send.images })),
        0,
        joinDraft,
      )
      return {
        ...state,
        ...(open &&
          backInBox(
            state,
            context,
            terminalId,
            words,
            most(),
            joinDraft,
            back.some((send) => send.by === "agent"),
          )),
        sends: setChatSends(state.sends, context, terminalId, left),
      }
    })
    // Nothing went back for a terminal that closed: its images go with it.
    if (!open) releaseImages(back.flatMap((send) => send.images))
    for (const send of back) {
      const settle = settles.get(send.ref)
      settles.delete(send.ref)
      if (failed && failed[0] === send.ref) settle?.reject(failed[1])
      else settle?.resolve(false)
    }
  }

  // A prompt of the chat's that a Stop withdrew, whose words no answer handed back: they come
  // back to the box, ahead of what it holds, and it follows nothing more.
  const backAgain = (key: TerminalKey, ref: string): void => {
    watches.get(ref)?.()
    watches.delete(ref)
    lostStops.delete(ref)
    handBack(key, (send) => send.ref === ref)
  }

  // Each terminal's latest take of what the agent's box holds.
  const takes = new Map<string, Promise<unknown>>()

  // Words a prompt took out of the agent's box are the person's again, ahead of what the box
  // holds now. Nothing goes back for a terminal that closed meanwhile.
  const wordsBack = (key: TerminalKey, words: string, agent: boolean): void => {
    if (!terminalOpen(key)) return
    const context = contextOf(key)
    const { terminalId } = key
    chat.update((state) => ({
      ...state,
      drafts: setChatDraft(
        state.drafts,
        context,
        terminalId,
        joinDraft(words, chatDraftOf(state.drafts, context, terminalId)),
        agent,
      ),
    }))
  }

  // The prompt's turn is over: it leaves the queue, and the next one goes. Its words being
  // back in the agent's own box would make the next one a draft there: those queued come
  // back to the chat's box instead.
  const finished = (key: TerminalKey, ref: string, inBox: boolean, keep = false): void => {
    watches.get(ref)?.()
    watches.delete(ref)
    lostStops.delete(ref)
    const own = sendsOf(key).find((send) => send.ref === ref)
    const was = own?.phase
    // A line the record never got can be sent again, or taken back to edit, with its images.
    if (own) {
      if (keep) keepSentImages(ref, own.images, own.draft)
      else {
        const held = chatAttachmentsOf(
          chat.store.getSnapshot().attachments,
          contextOf(key),
          key.terminalId,
        )
        // The record holds them now: their previews stay for its thumbnails, as long as it has room.
        keepRecordedImages(
          ref,
          own.images.filter((image) => !held.some((each) => each.preview === image.preview)),
        )
      }
    }
    update(key, (sends) => withSend(sends, contextOf(key), key.terminalId, ref, () => null))
    if (inBox) handBack(key, (send) => send.phase === "queued")
    // One that settled already let the next go.
    else if (was !== "settled") pump(key)
  }

  // Follows a prompt's receipt until it says whether the record has it: it is done once it
  // does, or once it is gone, as when the agent moved to another session.
  //
  // `doubt` for one whose answer the link lost (`InDoubt`): it went only if its receipt shows,
  // and its promise waits for that. Until then it stays on its way, holding the queue behind it,
  // as one sent does; with none by the wait, or once its agent moved on to another session, it
  // didn't go, and it comes back to the box with what was queued behind it, as a send that
  // failed does.
  const watch = (key: TerminalKey, ref: string, doubt = false): void => {
    const store = conversations!.conversation(key)
    let seen = false
    const session = store.getSnapshot().session
    let settled = false
    const unsent = (): void => {
      watches.get(ref)?.()
      watches.delete(ref)
      handBack(key, (send) => send.ref === ref || send.phase === "queued", [
        ref,
        new Error(inDoubtNote),
      ])
    }
    const look = (): void => {
      const conversation = store.getSnapshot()
      const receipt = receiptOf(conversation, ref)
      if (receipt && !seen && doubt) {
        const settle = settles.get(ref)
        settles.delete(ref)
        settle?.resolve(true)
      }
      if (receipt) seen = true
      // A Stop on its way decides what its withdrawal means (see `stopChat`), and one whose
      // answer the link lost leaves it to come back to the box.
      if (receipt?.state === "withdrawn" && stopping.get(key.terminalId)?.add(ref)) return
      if (receipt?.state === "withdrawn" && lostStops.has(ref)) return backAgain(key, ref)
      const gone = !receipt && (seen || (session !== null && conversation.session !== session))
      if (gone && doubt && !seen) return unsent()
      // Settled: the next goes at once, and its words stay to show it until its item
      // arrives, as the receipt carries none.
      if (!gone && receipt?.state === "settled" && receipt.item !== null) {
        if (conversation.items.length > receipt.item) return finished(key, ref, false)
        if (settled) return
        settled = true
        update(key, (sends) =>
          withSend(sends, contextOf(key), key.terminalId, ref, (send) => ({
            ...send,
            phase: "settled",
          })),
        )
        return pump(key)
      }
      if (gone || (receipt && receipt.state !== "pending"))
        finished(
          key,
          ref,
          receipt?.state === "in-box",
          receipt?.state === "unrecorded" || receipt?.state === "in-box",
        )
    }
    const unsubscribe = store.subscribe(look)
    // A receipt the backend dropped before this window saw it, as one whose session never
    // bound, holds the queue no longer than this.
    const unseen = setTimeout(() => {
      if (seen || !watches.has(ref)) return
      if (doubt) unsent()
      else finished(key, ref, false)
    }, unseenMs)
    watches.set(ref, () => {
      clearTimeout(unseen)
      unsubscribe()
    })
    look()
  }

  // Follows a prompt of images that no receipt follows until the record holds a turn after it, or
  // it has waited as long as a receipt does: its line shows meanwhile.
  const watchItems = (key: TerminalKey, ref: string): void => {
    const store = conversations!.conversation(key)
    const { items, session } = store.getSnapshot()
    const look = (): void => {
      const now = store.getSnapshot()
      if (now.items.length > items.length || now.session !== session) finished(key, ref, false)
    }
    const unsubscribe = store.subscribe(look)
    const unseen = setTimeout(() => {
      if (watches.has(ref)) finished(key, ref, false)
    }, unseenMs)
    watches.set(ref, () => {
      clearTimeout(unseen)
      unsubscribe()
    })
  }

  // Sends the terminal's next queued prompt, once no prompt before it is still on its way:
  // being typed, or sent and not yet in the agent's record.
  // Since when each prompt has waited behind rings, by ref, and what ends each terminal's wait.
  const ringWaits = new Map<string, number>()
  // What ends each terminal's hold, behind a ring or while its agent starts.
  const holds = new Map<string, () => void>()

  // Holds the terminal's queue behind the ring under way, `rest` at the least, then goes on. A
  // prompt that has waited `ringWaitMs` goes on all the same, for the agent to say.
  const holdForRing = (key: TerminalKey, ref: string, rest: number): void => {
    const { terminalId } = key
    if (holds.has(terminalId)) return
    const since = ringWaits.get(ref) ?? Date.now()
    ringWaits.set(ref, since)
    const conversation = conversations!.conversation(key)
    let rested = rest === 0
    const look = (): void => {
      if (rested && !conversation.getSnapshot().doorbell.ringing) release()
    }
    const stop = conversation.subscribe(look)
    const rests = setTimeout(() => {
      rested = true
      look()
    }, rest)
    const gives = setTimeout(() => release(), Math.max(rest, since + ringWaitMs - Date.now()))
    const release = (): void => {
      clearTimeout(rests)
      clearTimeout(gives)
      stop()
      holds.delete(terminalId)
      pump(key)
    }
    holds.set(terminalId, release)
  }

  // Holds the terminal's queue while its agent starts, then goes on: a prompt sent meanwhile
  // goes once the agent's prompt shows, past any screen of its own the person answers in its
  // terminal. One whose start came to nothing goes on too, for the backend to refuse.
  const holdForStart = (key: TerminalKey): void => {
    const { terminalId } = key
    if (holds.has(terminalId)) return
    const conversation = conversations!.conversation(key)
    const look = (): void => {
      if (!starting(key) || !terminalOpen(key)) release()
    }
    // The conversation tells of the agent's session; the terminal's status, looked at in turn.
    const stop = conversation.subscribe(look)
    const looks = setInterval(look, startLookMs)
    const release = (): void => {
      clearInterval(looks)
      stop()
      holds.delete(terminalId)
      pump(key)
    }
    holds.set(terminalId, release)
  }

  const pump = (key: TerminalKey): void => {
    const sends = sendsOf(key)
    const prompts = sends.filter((send) => send.to === null)
    if (prompts.some((send) => send.phase === "typing" || send.phase === "sent")) return
    const next = prompts.find((send) => send.phase === "queued")
    if (!next) return
    const context = contextOf(key)
    const { terminalId } = key
    if (holds.has(terminalId)) return
    if (starting(key)) {
      holdForStart(key)
      return
    }
    const waited = Date.now() - (ringWaits.get(next.ref) ?? Date.now())
    if (waited < ringWaitMs && conversations!.conversation(key).getSnapshot().doorbell.ringing) {
      holdForRing(key, next.ref, 0)
      return
    }
    update(key, (all) =>
      withSend(all, context, terminalId, next.ref, (send) => ({ ...send, phase: "typing" })),
    )
    // What the agent's box holds goes along only while the chat shows it. Words queued behind
    // others may go once the person has gone to the terminal, and may be typing there.
    const answering = answeringInTerminal(chat.store.getSnapshot().answering, context, terminalId)
    const shown = chatView() && !answering
    // It sets aside only a question the person saw as they sent it that still waits: one asked
    // since, while it waited its turn, is no question its words were written over.
    const asked = questionsAsked(key)
    const setAside = next.setAside?.filter((id) => asked.includes(id)) ?? []
    conversations!
      .send(key, next.text, {
        ref: next.ref,
        ...(next.by && { by: next.by }),
        ...(shown && { along: true }),
        ...(setAside.length > 0 && { setAside }),
        ...(next.images.length > 0 && {
          images: next.images.map(({ path }) => path!),
          at: next.at,
        }),
      })
      .then(
        (result) => {
          ringWaits.delete(next.ref)
          const settle = settles.get(next.ref)
          settles.delete(next.ref)
          settle?.resolve(true)
          if (result?.returned)
            wordsBack(key, result.returned, next.by === "agent" || result.by === "agent")
          if (!sendsOf(key).some((send) => send.ref === next.ref)) return
          if (!result?.tracked && next.images.length === 0) return finished(key, next.ref, false)
          update(key, (all) =>
            withSend(all, context, terminalId, next.ref, (send) => ({ ...send, phase: "sent" })),
          )
          if (result?.tracked) watch(key, next.ref)
          else watchItems(key, next.ref)
        },
        // It didn't go: back in the box with every prompt queued after it, which would only
        // have gone after it.
        (failure: unknown) => {
          const since = ringWaits.get(next.ref) ?? Date.now()
          if (failure instanceof RingUnderWay && Date.now() - since < ringWaitMs) {
            ringWaits.set(next.ref, since)
            update(key, (all) =>
              withSend(all, context, terminalId, next.ref, (send) => ({
                ...send,
                phase: "queued",
              })),
            )
            const words = returnedBy(failure)
            if (words) wordsBack(key, words, next.by === "agent" || returnedByAgent(failure))
            holdForRing(key, next.ref, ringRetryMs)
            return
          }
          ringWaits.delete(next.ref)
          // The link dropped as it went: on its way still, until its receipt tells. A shell
          // command has no receipt, nor words that answered a question set aside: no wait can
          // tell whether they went, so they come back at once, said as may have gone.
          const receipted = shellCommand(next.text) === undefined && setAside.length === 0
          if (failure instanceof InDoubt && !receipted) {
            handBack(key, (send) => send.ref === next.ref || send.phase === "queued", [
              next.ref,
              new Error(inDoubtNote),
            ])
            return
          }
          if (failure instanceof InDoubt && sendsOf(key).some((send) => send.ref === next.ref)) {
            update(key, (all) =>
              withSend(all, contextOf(key), key.terminalId, next.ref, (send) => ({
                ...send,
                phase: "sent",
              })),
            )
            return watch(key, next.ref, true)
          }
          handBack(key, (send) => send.ref === next.ref || send.phase === "queued", [
            next.ref,
            failure,
          ])
          const taken = returnedBy(failure)
          if (taken) wordsBack(key, taken, next.by === "agent" || returnedByAgent(failure))
        },
      )
  }

  const sendReply = async (key: TerminalKey, text: string, to: ChatReply): Promise<boolean> => {
    const context = contextOf(key)
    const { terminalId } = key
    if (chatReplySendOf(chat.store.getSnapshot().sends, context, terminalId) !== null)
      throw new Error("Your last answer is still on its way. Send again once it arrives.")
    // The draft as typed goes back on a failure, not the words as sent, trimmed.
    const draft = chatDraftOf(chat.store.getSnapshot().drafts, context, terminalId) || text
    const agent = fromAgent(context, terminalId)
    const ref = promptRef()
    chat.update((state) => ({
      ...state,
      drafts: setChatDraft(state.drafts, context, terminalId, ""),
      sends: setChatSends(state.sends, context, terminalId, [
        ...chatSendsOf(state.sends, context, terminalId),
        {
          ref,
          draft,
          text,
          images: [],
          at: [],
          to,
          phase: "typing",
          ...(agent && { by: "agent" as const }),
        },
      ]),
    }))
    try {
      await conversations!.answer(
        key,
        to.request,
        replyAnswer(to, text),
        ...(agent ? (["agent"] as const) : []),
      )
    } catch (failure) {
      handBack(key, (send) => send.ref === ref)
      throw failure
    }
    // The reply ends with its answer. Words typed while it went were written as a reply, so
    // they are held for the person's edit, as for a reply whose question went, never sent as
    // a message unread.
    chat.update((state) => {
      const replied = sameReply(chatReplyOf(state.replies, context, terminalId), to)
      const typed = chatDraftOf(state.drafts, context, terminalId).trim() !== ""
      return {
        ...state,
        sends: withSend(state.sends, context, terminalId, ref, () => null),
        ...(replied && {
          replies: setChatReply(state.replies, context, terminalId, typed ? "held" : null),
        }),
      }
    })
    return true
  }

  // The terminals whose box the chat passes keys to, or whose box still shows them, and when it
  // last stopped passing, as the box may show the keys later than that.
  const passing = new Map<string, Exclude<PassingState, "off">>()
  const passedAt = new Map<string, number>()

  // Saves a pasted image on the agent's machine and marks its attachment ready, or failed with
  // why. An attachment taken off meanwhile is left alone.
  // One image goes up at a time, whichever terminal, so the bytes of eight big ones are not all
  // in memory at once.
  let uploads: Promise<void> = Promise.resolve()
  const upload = (key: TerminalKey, id: string, file: File): void => {
    uploads = uploads.then(() => save(key, id, file))
  }
  const save = async (key: TerminalKey, id: string, file: File): Promise<void> => {
    const context = contextOf(key)
    const { terminalId } = key
    // Taken off while it waited its turn.
    if (
      !chatAttachmentsOf(chat.store.getSnapshot().attachments, context, terminalId).some(
        (each) => each.id === id,
      )
    )
      return
    const settle = (change: (attachment: Attachment) => Attachment): void =>
      void chat.update((state) => {
        const attachments = withAttachment(state.attachments, context, terminalId, id, change)
        return attachments === state.attachments ? state : { ...state, attachments }
      })
    try {
      const max = conversations?.imageMaxBytes
      if (max !== undefined && file.size > max)
        throw new Error(`It is over ${Math.floor(max / (1024 * 1024))} MiB.`)
      const path = await conversations!.uploadImage!(key, {
        name: uploadName(file, new Date()),
        data: new Uint8Array(await file.arrayBuffer()),
      })
      settle((attachment) => ({ ...attachment, state: "ready", path }))
    } catch (failure) {
      console.error("Could not save a pasted image on the agent's machine:", failure)
      const error =
        failure instanceof Error && failure.message ? failure.message : "It didn't upload."
      settle((attachment) => ({ ...attachment, state: "failed", error }))
    }
  }

  return {
    attachChatImages: (key, files, selection) => {
      if (!conversations?.uploadImage)
        return { refusal: "This backend can't take images.", caret: null }
      const context = contextOf(key)
      const { terminalId } = key
      const images = files.filter((file) => conversations.imageTypes?.includes(file.type))
      const held = chatAttachmentsOf(chat.store.getSnapshot().attachments, context, terminalId)
      const room = Math.max(0, most() - held.length)
      const names = held.map(({ name }) => name)
      const label = (file: File): string => {
        const name = labelFor(uploadName(file, new Date()), names)
        names.push(name)
        return name
      }
      const first = nextMark(
        chatDraftOf(chat.store.getSnapshot().drafts, context, terminalId),
        held,
      )
      const added = images.slice(0, room).map((file, index) => ({
        file,
        attachment: {
          id: promptRef(),
          n: first + index,
          name: label(file),
          preview: previewOf(file),
          state: "uploading",
          path: null,
          error: null,
        } satisfies Attachment,
      }))
      let caret: number | null = null
      if (added.length > 0) {
        chat.update((state) => {
          const draft = chatDraftOf(state.drafts, context, terminalId)
          const put = insertMarks(
            draft,
            selection?.start ?? draft.length,
            selection?.end ?? draft.length,
            added.map(({ attachment }) => attachment.n),
          )
          caret = put.caret
          return {
            ...state,
            imageNotes: withValue(state.imageNotes, context, terminalId, undefined),
            drafts: setChatDraft(state.drafts, context, terminalId, put.text, acting()),
            attachments: setChatAttachments(state.attachments, context, terminalId, [
              ...chatAttachmentsOf(state.attachments, context, terminalId),
              ...added.map(({ attachment }) => attachment),
            ]),
          }
        })
        for (const { file, attachment } of added) upload(key, attachment.id, file)
      }
      const refusal =
        images.length > added.length
          ? `A message takes at most ${most()} images.`
          : images.length < files.length
            ? "Only PNG, JPEG, GIF or WebP images can be attached."
            : null
      return { refusal, caret }
    },
    removeChatImage: (context, terminalId, id) => {
      const gone = chatAttachmentsOf(chat.store.getSnapshot().attachments, context, terminalId)
      releaseImages(gone.filter((each) => each.id === id))
      chat.update((state) => {
        const image = chatAttachmentsOf(state.attachments, context, terminalId).find(
          (each) => each.id === id,
        )
        const attachments = withAttachment(state.attachments, context, terminalId, id, () => null)
        return attachments === state.attachments || !image
          ? state
          : {
              ...state,
              attachments,
              drafts: setChatDraft(
                state.drafts,
                context,
                terminalId,
                withoutMark(chatDraftOf(state.drafts, context, terminalId), image.n),
                acting(),
              ),
              imageNotes: withValue(state.imageNotes, context, terminalId, undefined),
            }
      })
    },
    restoreChat: (context, terminalId, words, images) =>
      void chat.update((state) => ({
        ...state,
        ...backInBox(
          state,
          context,
          terminalId,
          { text: withMissingMarks(words, images, joinDraft), images },
          most(),
          joinDraft,
          acting(),
        ),
      })),
    setChatPassing: (terminalId, state) => {
      if (state !== "off") passing.set(terminalId, state)
      else if (passing.delete(terminalId)) passedAt.set(terminalId, Date.now())
    },
    setChatDraft: (terminalId, text, given) => {
      const context = given ?? currentContext()
      chat.update((state) => {
        const drafts = setChatDraft(state.drafts, context, terminalId, text, acting())
        if (drafts === state.drafts) return state
        const held = chatReplyOf(state.replies, context, terminalId) === "held"
        // An image whose placeholder the edit took out goes with it.
        const { kept, gone } = heldImages(
          text,
          chatAttachmentsOf(state.attachments, context, terminalId),
        )
        releaseImages(gone)
        return {
          ...state,
          drafts,
          ...(gone.length > 0 && {
            attachments: setChatAttachments(state.attachments, context, terminalId, kept),
            imageNotes: withValue(state.imageNotes, context, terminalId, undefined),
          }),
          ...(held && {
            replies: setChatReply(state.replies, context, terminalId, null),
          }),
        }
      })
    },
    appendChatDraft: (context, terminalId, words) =>
      void chat.update((state) => {
        const draft = chatDraftOf(state.drafts, context, terminalId)
        return {
          ...state,
          drafts: setChatDraft(
            state.drafts,
            context,
            terminalId,
            joinDraft(draft, words),
            acting(),
          ),
        }
      }),
    tellChatDraft: (context, terminalId, words) => {
      const told = toldDraft(
        chatDraftOf(chat.store.getSnapshot().drafts, context, terminalId),
        words,
      )
      if (told === null) return false
      void chat.update((state) => {
        // The draft may have changed since: it is read again, and a shell command stops it.
        const next = toldDraft(chatDraftOf(state.drafts, context, terminalId), words)
        return next === null
          ? state
          : { ...state, drafts: setChatDraft(state.drafts, context, terminalId, next, acting()) }
      })
      return true
    },
    takeBox: async (key, { ahead = false } = {}) => {
      // A shell command and a message don't make one draft: the box stays, and shows.
      const shown = conversations?.conversation(key).getSnapshot()
      const box = shown?.box
      const held = box && `${box.mode === "shell" ? "!" : ""}${box.text}`
      const draft = chatDraftOf(chat.store.getSnapshot().drafts, contextOf(key), key.terminalId)
      if (held && !mixes(held, draft)) return false
      // The box's text is the keys the chat passes, or they are on their way out of it: while
      // passing ends, and a while after, as the box shows them late.
      const passed = passing.get(key.terminalId)
      if (passed === "on" || shown?.slice?.reason === "menu") return false
      const lately = Date.now() - (passedAt.get(key.terminalId) ?? -Infinity) <= passedLingerMs
      if ((passed === "ending" || lately) && held && draft !== "") {
        if (held.startsWith(draft) || draft.startsWith(held)) return false
      }
      const agent = acting()
      const taking = (
        conversations?.takeBox?.(key) ?? Promise.resolve<BoxReturn>({ words: null })
      ).then(({ words, images: paths, at, by }) => {
        const images = imagesFor(key, paths)
        if ((!words && images.length === 0) || !terminalOpen(key)) return false
        const context = contextOf(key)
        const { terminalId } = key
        chat.update((state) => ({
          ...state,
          ...backInBox(
            state,
            context,
            terminalId,
            withMarks(words ?? "", images, at),
            most(),
            ahead && images.length === 0 ? typedOn : takenDraft,
            agent || by === "agent",
          ),
        }))
        return true
      })
      takes.set(key.terminalId, taking)
      return await taking
    },
    putDraft: async (key) => {
      // Words on their way from the agent's box are part of what goes back.
      const agent = acting()
      await takes.get(key.terminalId)
      const context = contextOf(key)
      const { terminalId } = key
      const state = chat.store.getSnapshot()
      const draft = chatDraftOf(state.drafts, context, terminalId)
      // Words written as a reply are for its question, and those on their way wait for the
      // ones before them to go.
      const busy = chatReplyOf(state.replies, context, terminalId) !== null
      // Its placeholders mean nothing in the agent's box, which takes no images from here.
      const imaged = chatAttachmentsOf(state.attachments, context, terminalId).length > 0
      if (!draft.trim() || busy || imaged || sendsOf(key).length > 0) return
      const marked = agent || agentDraft(state.drafts, context, terminalId)
      if (!(await conversations?.putBox?.(key, draft, ...(marked ? (["agent"] as const) : []))))
        return
      chat.update((now) =>
        chatDraftOf(now.drafts, context, terminalId) === draft
          ? { ...now, drafts: setChatDraft(now.drafts, context, terminalId, "") }
          : now,
      )
    },
    sendChat: async (key, text, to, given) => {
      if (!conversations) throw new Error("This backend can't reach the agent.")
      const context = contextOf(key)
      const { terminalId } = key
      // Neither a reply nor a shell command takes images: the draft and its images stay as they
      // are, for the person to remove them or send them as a message.
      const imaged =
        chatAttachmentsOf(chat.store.getSnapshot().attachments, context, terminalId).length > 0
      if (to && imaged && given === undefined) throw new Error(replyImagesNote)
      if (to) return await sendReply(key, text, to)
      if (imaged && given === undefined && shellCommand(text) !== undefined)
        throw new Error(shellImagesNote)
      const own = given === undefined
      const held = own
        ? chatAttachmentsOf(chat.store.getSnapshot().attachments, context, terminalId)
        : []
      // Images go with a message, not with a shell command, which only text can be.
      const shell = shellCommand(text) !== undefined
      const carried = given ?? (shell ? [] : held)
      const hold = attachmentsHold(carried)
      if (hold) throw new Error(hold)
      // The draft as typed, its placeholders in it, goes back on a failure, not the words as
      // sent, trimmed. A line sent again has its own, in its words.
      const draft = own
        ? chatDraftOf(chat.store.getSnapshot().drafts, context, terminalId) || text
        : withMissingMarks(text, carried, joinDraft)
      // What goes to the agent: the words without the placeholders, and where each image stood.
      const split = carried.length > 0 ? splitDraft(draft, carried) : null
      const images = split?.images ?? []
      const sentText = split ? split.text : text
      const places = split?.at ?? []
      const ref = promptRef()
      const sent = new Promise<boolean>((resolve, reject) => settles.set(ref, { resolve, reject }))
      // A message sent while the agent asks a question goes over it, setting it aside, as the
      // person saw it asked; a shell command never does, nor words queued before it was asked.
      const setAside = shell ? [] : questionsAsked(key)
      const agent =
        acting() || (own && agentDraft(chat.store.getSnapshot().drafts, context, terminalId))
      chat.update((state) => ({
        ...state,
        drafts: setChatDraft(state.drafts, context, terminalId, ""),
        // The images go with the message; those a shell command leaves behind are let go.
        attachments:
          own && held.length > 0
            ? setChatAttachments(state.attachments, context, terminalId, [])
            : state.attachments,
        imageNotes: withValue(state.imageNotes, context, terminalId, undefined),
        sends: setChatSends(state.sends, context, terminalId, [
          ...chatSendsOf(state.sends, context, terminalId),
          {
            ref,
            draft,
            text: sentText,
            images,
            at: places,
            to: null,
            phase: "queued",
            ...(agent && { by: "agent" as const }),
            ...(setAside.length > 0 && { setAside }),
          },
        ]),
      }))
      const at = Date.now()
      pump(key)
      const went = await sent
      // A command has no receipt, so the history keeps it from here.
      if (went && shellCommand(text) !== undefined)
        chat.update((state) => ({
          ...state,
          shells: withShell(state.shells, context, terminalId, { text, at }),
        }))
      return went
    },
    clearBox: async (key, seen) => {
      if (conversations?.clearBox && !(await conversations.clearBox(key, seen)))
        throw boxNotCleared()
    },
    stopChat: async (key) => {
      if (!conversations) throw new Error("This backend can't reach the agent.")
      // Out of the queue at once, so none goes while the turn is being stopped.
      let agent = acting()
      const queued = sendsOf(key).filter((send) => send.phase === "queued")
      const refs = new Set(queued.map((send) => send.ref))
      update(key, (sends) =>
        setChatSends(
          sends,
          contextOf(key),
          key.terminalId,
          chatSendsOf(sends, contextOf(key), key.terminalId).filter((send) => !refs.has(send.ref)),
        ),
      )
      let returned: string | null = null
      let handed: readonly string[] | undefined
      let places: readonly number[] | undefined
      // Whether the Stop's answer came; else what failed it.
      let answered = false
      let failure: unknown
      const withdrawn = new Set<string>()
      stopping.set(key.terminalId, withdrawn)
      try {
        // A Stop while the agent asks questions sets those aside and stops the agent.
        const asked = questionsAsked(key)
        const result = await conversations.interrupt(
          key,
          asked.length > 0 ? { setAside: asked } : undefined,
        )
        agent ||= result.by === "agent"
        returned = result.words
        handed = result.images
        places = result.at
        answered = true
      } catch (error) {
        failure = error
        throw error
      } finally {
        if (stopping.get(key.terminalId) === withdrawn) stopping.delete(key.terminalId)
        // Back in the box after what the agent handed back, which it had before them.
        const context = contextOf(key)
        const { terminalId } = key
        const open = terminalOpen(key)
        // What the agent's box gave back first, with its images where they stood, then what
        // waited in the chat.
        const back = gathered(
          [
            withMarks(returned ?? "", imagesFor(key, handed), places),
            ...queued.map((send) => ({ text: send.draft, images: send.images })),
          ],
          0,
          joinDraft,
        )
        if (!open) releaseImages(back.images)
        if (open && (back.text || back.images.length > 0))
          chat.update((state) => ({
            ...state,
            ...backInBox(
              state,
              context,
              terminalId,
              back,
              most(),
              joinDraft,
              agent || queued.some((send) => send.by === "agent"),
            ),
          }))
        for (const send of queued) {
          settles.get(send.ref)?.resolve(false)
          settles.delete(send.ref)
        }
        // The chat's prompts the Stop withdrew: with its answer, their words were in what it
        // handed back; without it, they come back to the box from the chat's own copy, ahead
        // of what came back before them. One whose receipt says so later, after an answer
        // the link lost, comes back then.
        for (const ref of withdrawn)
          if (answered) finished(key, ref, false)
          else backAgain(key, ref)
        if (failure instanceof InDoubt)
          for (const send of sendsOf(key))
            if (send.to === null && send.phase === "sent" && !withdrawn.has(send.ref))
              lostStops.add(send.ref)
      }
    },
    setChatReply: (context, terminalId, to) =>
      void chat.update((state) => {
        const replies = setChatReply(state.replies, context, terminalId, to)
        return replies === state.replies ? state : { ...state, replies }
      }),
  }
}
