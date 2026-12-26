import {
  movedOrder,
  nextAccountChange,
  runningSeats,
  sameSeats,
} from "@novadeck/core/agents/account-usage"
import { watchPerson } from "@novadeck/core/person"
import type { TerminalKey } from "@novadeck/core/port"
import { waitingAgents } from "@novadeck/core/terminals/ending"
import { nextWaitingChange } from "@novadeck/core/terminals/waiting"
import type { TerminalMetadata, Workspace } from "@novadeck/core/types"
import { useRenderAt } from "@novadeck/toolkit/useRenderAt"
import { useTourBusy, useTourOffer } from "@novadeck/tour/TourProvider"
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"

import { FeedbackButton } from "../feedback/FeedbackButton"
import { FooterHelp } from "../shell/FooterHelp"
import { nothingToCheck, restartCheck, riskKey } from "../shell/restart-check"
import {
  readSubscriptionOrder,
  subscriptionOrder,
  writeSubscriptionOrder,
} from "../shell/shell-storage"
import { SubscriptionUsage } from "../shell/SubscriptionUsage"
import { WorkspaceFooter } from "../shell/WorkspaceFooter"
import { programIcon } from "../terminals/processes/profiles"
import { chatOfferDue, selectedAgentCanChat } from "./chat-offer"
import { useUiState, useWorkspaceServices, useWorkspaceState } from "./controller/context"
import { useAccounts } from "./controller/footer-accounts"
import { FooterAwakeCup } from "./FooterAwakeCup"
import { useShownMurmur } from "./murmur-shown"
import { crashLoopQuestion, currentState, shallowEqual } from "./selectors"
import { chatViewOn, dismissWhatsNew, keepAwakeOn } from "./ui-store"
import { useBusyTerminals } from "./use-busy-terminals"
import { useFailingOrigins } from "./use-failing-origins"
import { useOfferNews } from "./use-offer-news"
import { useMachines } from "./useMachines"

// Every terminal of every session of every project, in their order: the same array while none
// has changed, so a workspace change elsewhere costs nothing.
const allTerminals = (workspace: Workspace): readonly TerminalMetadata[] =>
  workspace.projects.flatMap((project) =>
    project.history.flatMap((session) => session.state.roster.terminals),
  )
const noTerminals = (): readonly TerminalMetadata[] => none
const none: readonly TerminalMetadata[] = []
const sameTerminals = (a: readonly TerminalMetadata[], b: readonly TerminalMetadata[]): boolean =>
  a.length === b.length && a.every((terminal, index) => terminal === b[index])

const always = (): (() => void) => () => {}

// The footer wired to the workspace's counts and the account's subscriptions.
export const FooterSection = memo((): React.JSX.Element => {
  const { backend, commands, navigation, ui, workspace: store } = useWorkspaceServices()
  const { updates, portable: portableApp } = backend
  // The title of a terminal's window as it is now; none once it has closed.
  const titleOf = useCallback(
    (key: TerminalKey): string | undefined =>
      store
        .getSnapshot()
        .projects.find((project) => project.id === key.projectId)
        ?.history.find((session) => session.id === key.workspaceSessionId)
        ?.state.roster.terminals.find((terminal) => terminal.id === key.terminalId)?.name,
    [store],
  )
  const crashes = useUiState((state) => state.crashLoop)
  // The coffee cup shows while Keep awake is on, where the app takes a wish and says whether it holds.
  const awakeOn = useUiState(keepAwakeOn)
  const { keepAwakeFor, keepAwakeHolding } = backend
  // The Help menu offers the onboarding tour again, an experimental feature: it shows only while
  // IS_EXPERIMENTAL and its switch (`tourHelp`) are on, and where the backend has a tour, which its
  // one item offers. Where the backend has no such switch (a runner before revision 33), Nova's
  // switch, which held the tour then, stands for it.
  const novaOn = useSyncExternalStore(
    backend.nova?.enabled.subscribe ?? always,
    () => backend.nova?.enabled.getSnapshot() ?? false,
  )
  const helpOn = useSyncExternalStore(
    backend.tourHelp?.enabled.subscribe ?? always,
    () => backend.tourHelp?.enabled.getSnapshot() ?? false,
  )
  const tourOn =
    useUiState((state) => state.flags.IS_EXPERIMENTAL) && (backend.tourHelp ? helpOn : novaOn)
  const tour = useTourOffer()
  const helpItems = useMemo(
    () => (tour ? [{ value: "tour", label: "Take the tour", onSelect: () => tour.offer() }] : []),
    [tour],
  )
  const offer = useUiState((state) => state.update)
  const portableCardOpen = useUiState((state) => state.portableCardOpen)
  const whatsNew = useUiState((state) => state.whatsNew)
  const sandbox = useUiState((state) => state.sandbox)
  const sandboxOpen = useUiState((state) => state.sandboxOpen)
  const origin = useFailingOrigins()
  const portableState = useUiState((state) => state.portable)
  const portable = portableState?.portable === true
  // A desktop app that can say it is portable has not yet: the sandbox chip waits, so it does not
  // flash on a copy whose install entry replaces it.
  const portablePending = useUiState((state) => state.portable === null) && !!portableApp
  const {
    news,
    settled: newsSettled,
    askAgain,
  } = useOfferNews(portable ? portableApp?.news : undefined, offer)
  // The card coming up asks again for notes a failure that may pass left out.
  const portableShown = useCallback(() => {
    commands.portableCardShown()
    askAgain()
  }, [commands, askAgain])
  // A dialog, the switcher or a question holds the notice back until it is answered.
  const asking = useUiState(
    (state) =>
      state.location.route.dialog !== null ||
      state.closing !== null ||
      state.recent.switcher !== null ||
      crashLoopQuestion(state) > 0,
  )
  // The welcome is the app's first window's.
  const welcomeOpen = useSyncExternalStore(
    backend.agents?.welcome.subscribe ?? always,
    () => backend.agents?.welcome.getSnapshot() ?? false,
  )
  const welcome = welcomeOpen && backend.projectWindows?.extra !== true
  // A tour that runs, or whose closing card is up: its spotlight and coach are not a dialog, so
  // the offer, whose Try Agent Chat would change how the tour's agent shows, waits until it ends.
  const tourBusy = useTourBusy()
  const chatView = useUiState(chatViewOn)
  const chatOfferAnswered = useUiState((state) => state.chatOfferAnswered)
  const chatOfferHeld = useUiState((state) => state.chatOfferHeld)
  const canChat = useWorkspaceState(selectedAgentCanChat, Object.is)
  const chatOfferWanted = chatOfferDue({
    reads: backend.conversations !== undefined,
    chatView,
    answered: chatOfferAnswered,
    held: chatOfferHeld,
    welcome,
    canChat,
    touring: tourBusy,
  })
  const murmur = useShownMurmur(backend)
  const murmurState = useSyncExternalStore(murmur?.state.subscribe ?? always, () =>
    murmur?.state.getSnapshot(),
  )
  // A downloaded update the person can restart into now: not a portable copy, which has its
  // own chip, and only from a desktop app that can.
  const restartable = !!updates?.restart && !portable && !portablePending && offer?.kind === "ready"
  // Every terminal of every session, which a restart would do something to; none watched
  // while no update waits, so the footer isn't redrawn for terminals nobody asks about.
  const everyTerminal = useWorkspaceState(restartable ? allTerminals : noTerminals, sameTerminals)
  // The card is up: the runner is asked about shells only then.
  const [restartShown, setRestartShown] = useState(false)
  const { busy, answer, refresh } = useBusyTerminals(
    backend.busyTerminals,
    restartable && restartShown,
  )
  const restartPlan = useMemo(
    () => (restartable ? restartCheck(everyTerminal, busy) : nothingToCheck),
    [restartable, everyTerminal, busy],
  )
  // What the card shows now, for Restart now to compare a fresh read with.
  const shown = useRef({ everyTerminal, restartPlan, answer })
  useEffect(() => {
    shown.current = { everyTerminal, restartPlan, answer }
  })
  // Whether the restart may go on after a fresh read: not when it names work the card did not
  // show, which it then shows, nor when the read failed while the card had no answer yet, which
  // it then says. Anything the card already showed, or could not show, holds nothing back.
  const mayRestart = useCallback(async (): Promise<boolean> => {
    const before = shown.current
    const told = await refresh()
    if (told === undefined) return before.answer !== "pending"
    const after = restartCheck(shown.current.everyTerminal, {
      busy: new Set(told.busy),
      unknown: new Set(told.unknown),
    })
    const seen = new Set(before.restartPlan.risks.map(riskKey))
    return after.risks.every((risk) => seen.has(riskKey(risk)))
  }, [refresh])
  const [appVersion, setAppVersion] = useState<string>()
  useEffect(() => {
    if (!restartable || !backend.version) return undefined
    let current = true
    backend.version().then(
      (known) => {
        if (current) setAppVersion(known)
      },
      () => {},
    )
    return () => {
      current = false
    }
  }, [restartable, backend])
  const zen = useUiState((state) => Boolean(state.shell.zen))
  const navigate = useUiState((state) => state.shell.navigate)
  const { count, running, waiting, asleep, waitingChange } = useWorkspaceState((workspace) => {
    const { terminals } = currentState(workspace).roster
    const now = Date.now()
    // Agents that ended their turn to wait on something count apart, never as running; a
    // wake-up passing makes one idle again, so the count is read again then.
    const waits = waitingAgents(terminals, now)
    return {
      waiting: waits.length,
      asleep: terminals.filter((terminal) => terminal.state === "sleeping").length,
      waitingChange: waits.reduce<number | undefined>((soonest, terminal) => {
        const next = nextWaitingChange(terminal, now)
        return next === undefined || (soonest !== undefined && soonest < next) ? soonest : next
      }, undefined),
      // Windows undocked from a terminal's companion aren't terminals.
      count: terminals.length,
      // Not those that wait, which are counted apart.
      running: terminals.filter((terminal) => terminal.state === "running").length - waits.length,
    }
  }, shallowEqual)
  useRenderAt(waitingChange)
  const seats = useWorkspaceState(runningSeats, sameSeats)
  // The order the person left the subscriptions in, kept for their next visit.
  // The person's, so it follows another device's change (core's person.ts).
  const [order, setOrder] = useState(readSubscriptionOrder)
  useEffect(
    () =>
      watchPerson((key) => {
        if (key === subscriptionOrder.key) setOrder(readSubscriptionOrder())
      }),
    [],
  )
  // The time windows and readings are measured against, moved on as the soonest one resets
  // or turns stale, so the pill follows then though nothing new is reported.
  const [now, setNow] = useState(Date.now)
  // Where a harness runs on more than one machine, each one's account says "on <word>".
  const machineList = useMachines()
  const here = backend.machines?.here
  const machineWords = useMemo(
    () => ({
      ...(here !== undefined && { here }),
      words: Object.fromEntries(machineList.map(({ id, word }) => [id, word])),
    }),
    [machineList, here],
  )
  const accounts = useAccounts(
    backend.telemetry,
    seats,
    now,
    order,
    machineWords,
    backend.accountLimits,
  )
  const nextChange = nextAccountChange(accounts)
  useEffect(() => {
    if (nextChange === undefined) return undefined
    // A timer waits at most about 24.8 days; a change further off is waited for in turns.
    const longest = 2 ** 31 - 1
    let timer: ReturnType<typeof setTimeout>
    const wait = (): void => {
      const left = Math.max(0, nextChange - Date.now()) + 50
      timer = setTimeout(left > longest ? wait : () => setNow(Date.now()), Math.min(left, longest))
    }
    wait()
    return () => clearTimeout(timer)
  }, [nextChange])
  const move = (from: number, to: number): void => {
    const next = movedOrder(accounts, order, from, to)
    setOrder(next)
    writeSubscriptionOrder(next)
  }
  return (
    <WorkspaceFooter
      hidden={zen}
      count={count}
      running={running}
      waiting={waiting}
      asleep={asleep}
      navigate={navigate}
      onRetry={crashes > 0 && backend.crashLoop ? commands.retryAfterCrashLoop : undefined}
      // A copy that updates itself shows only its downloads; a portable one, which can't,
      // has its install entry, with the release it is missing.
      progress={updates && !portable ? offer : null}
      restart={
        restartable && updates.restart
          ? {
              offer,
              from: appVersion,
              check: restartPlan,
              answer,
              recheck: mayRestart,
              onShownChange: setRestartShown,
              onRestart: updates.restart,
              onGoTo: (terminalId) => {
                commands.reveal(terminalId)
                // After the move has been through, as the name chip does.
                requestAnimationFrame(() => {
                  const { view } = currentState(store.getSnapshot())
                  commands.setKeyboardFocus({ id: terminalId, view })
                })
              },
              blocked: asking || welcome || sandboxOpen,
            }
          : undefined
      }
      noticeOpen={sandboxOpen}
      // It takes turns with the other notices in its corner: a dialog, the sandbox notice or
      // a portable copy's card (which an installed copy that was updated never has) goes first.
      whatsNew={
        whatsNew && backend.whatsNew
          ? {
              notes: whatsNew,
              blocked: asking || welcome || sandboxOpen || (portable && portableCardOpen),
              onDismiss: () => dismissWhatsNew(backend.whatsNew, ui),
              returnFocus: () => {
                const { selected, view } = currentState(store.getSnapshot())
                if (!selected) return false
                commands.setKeyboardFocus({ id: selected, view })
                return true
              },
            }
          : undefined
      }
      // Agent Chat's one-time offer goes before What's new (WorkspaceFooter.tsx), and waits for
      // the same: a dialog, the sandbox notice or a portable copy's card.
      chatOffer={
        chatOfferWanted
          ? {
              blocked: asking || sandboxOpen || (portable && portableCardOpen),
              onTurnOn: commands.acceptChatOffer,
              onDecline: commands.declineChatOffer,
              returnFocus: () => {
                const { selected, view } = currentState(store.getSnapshot())
                if (!selected) return false
                commands.setKeyboardFocus({ id: selected, view })
                return true
              },
            }
          : undefined
      }
      available={
        updates && !portable && !portablePending && offer?.kind === "available"
          ? {
              version: offer.version,
              onOpenPage: updates.openPage,
              onAllow: offer.allow === true ? updates.allow : undefined,
            }
          : undefined
      }
      portable={
        portable && portableApp
          ? {
              offer: updates ? (offer ?? undefined) : undefined,
              news,
              newsSettled,
              portable: {
                // The install entry covers the sandbox notice a portable copy would show.
                unsandboxed: sandbox !== null && !sandbox.sandboxed,
                onInstall: portableApp.install,
                install:
                  portableState?.portable === true ? portableState.install : { phase: "idle" },
                dataFolder: portableState?.portable === true ? portableState.dataFolder : undefined,
                onDownload: portableApp.openDownload,
                onShowFolder: portableApp.showDataFolder,
              },
              open: portableCardOpen,
              blocked: asking || welcome || sandboxOpen,
              onOpenChange: commands.setPortableCardOpen,
              onShown: portableShown,
              returnFocus: () => {
                const { selected, view } = currentState(store.getSnapshot())
                if (!selected) return false
                commands.setKeyboardFocus({ id: selected, view })
                return true
              },
            }
          : undefined
      }
      murmur={
        murmur && murmurState
          ? {
              state: murmurState,
              actions: murmur,
              blocked: asking || welcome || sandboxOpen || (portable && portableCardOpen),
              returnFocus: () => {
                const { selected, view } = currentState(store.getSnapshot())
                if (selected) commands.setKeyboardFocus({ id: selected, view })
              },
              openAddons: () => navigation.go({ dialog: "preferences", section: "addons" }),
            }
          : undefined
      }
      sandbox={
        sandbox && !sandbox.sandboxed && !portable && !portablePending
          ? {
              fix: sandbox.fix,
              open: sandboxOpen,
              blocked: asking || welcome,
              onOpenChange: commands.setSandboxOpen,
            }
          : undefined
      }
      origin={origin}
      usage={<SubscriptionUsage accounts={accounts} onMove={move} />}
      awake={
        awakeOn && keepAwakeFor && keepAwakeHolding && <FooterAwakeCup holding={keepAwakeHolding} />
      }
      feedback={
        backend.feedback && (
          <FeedbackButton feedback={backend.feedback} titleOf={titleOf} iconOf={programIcon} />
        )
      }
      help={tourOn && tour && <FooterHelp items={helpItems} />}
    />
  )
})
