import type { Page, PageState, SignInClosed as Closed } from "@novadeck/core/page"
import { createStore, type Store } from "@novadeck/core/store"
import { readSignInCode, signInFragment } from "@novadeck/protocol"
import { connectRunner, hasCode, type Runner } from "@novadeck/runner-client"
import { refusalOf, WireError } from "@novadeck/wire"
import type { Transport } from "@novadeck/wire/client"

import { CodeRefused, SignInClosed } from "./http"
import type { PageTabs, TabNews } from "./tabs"
import { cookieSocket } from "./transport"
import { hostRefused, moved, outdated, unchecked } from "./tunnel"

// The page a runner serves to a browser (architecture/multi-runner-3b-ui.md): how it stands
// before the app shows, and signing in and out. The page is a device of its own runner, signed in
// by a one-use code traded for an HttpOnly cookie its script never reads, which the browser sends
// with each connection to the runner, from every tab. The page connects its own runner itself, and
// hands the connection to the app (`connect`) once it is signed in.

export type PageOptions = {
  // The own runner's address for the page (`pageRunnerUrl`).
  readonly url: string
  // What the page calls itself as it signs in (`deviceName`).
  readonly name: string
  // Trades a code for the cookie (`httpSignIn`), resolving the device it made: rejects with
  // `CodeRefused`, or as unreachable.
  readonly signIn?: (code: string, name: string) => Promise<string | undefined>
  // The command a person runs the runner by in its shell (`httpCommand`), asked once; none
  // names none.
  readonly command?: () => Promise<string | null>
  // Revokes this device and clears the cookie (`httpSignOut`).
  // Resolves once signed out. Over the tunnel it says whether the computer heard it (`told`):
  // the phone's key goes either way.
  readonly signOut: () => Promise<void | { readonly told: boolean }>
  // The sign-in code in the page's address (`#sign-in=<code>`), then taken out of it.
  readonly fragment?: {
    readonly read: () => string
    readonly strip: () => void
    // Calls `listener` when the address's fragment changes, as a link opened in this tab does
    // without loading the page again; returns what stops it.
    readonly watch?: (listener: () => void) => () => void
  }
  // The page's other tabs, which share its cookie (`pageTabs`).
  readonly tabs?: PageTabs
  readonly connect?: (transport: Transport, options: { signal: AbortSignal }) => Promise<Runner>
  // How the own runner is reached: by the cookie at `url` (`cookieSocket`) unless given, as the
  // tunnel's channel is (`tunnelSocket`).
  readonly transport?: () => Transport
  // How long it waits before reaching the runner again, after `attempt` failures in a row.
  readonly retryMs?: (attempt: number) => number
  // How long the app's connection may be away before the page says it can't reach its runner
  // (10 s, past the wire's longest wait between tries, 5 s, after its first four): a runner
  // restarting, or a blip, comes back sooner and changes nothing.
  readonly awayMs?: number
  // Over the tunnel: where the phone pairs again (`Page.tunnel`), and how the page loads again
  // once its relay is updated (`retry` from `relay-outdated`).
  readonly tunnel?: {
    readonly pair: () => void | Promise<void>
    readonly reload: () => void
    // True hands confirmation to native before changing this page or its current session.
    readonly requestUnpair?: () => boolean
    readonly targetName?: Store<string | undefined>
    // Reopens the guest after a completed sign-out or another tab changing its identity.
    readonly reset?: () => void
  }
}

export type PageSession = Page & {
  // Counts each sign-in that became current: the app starts again for each.
  readonly session: Store<number>
  // The own runner, connected by the cookie, for the app to start from; rejects where it can't be
  // (the page's state then says why), with a refusal the app shows meanwhile.
  readonly connect: (signal: AbortSignal) => Promise<Runner>
  // The own runner the app runs on now, where it does.
  readonly current: () => Runner | undefined
  // This browser's device id on its own runner, where it is known.
  readonly device: () => string | undefined
  // Counts each time a reconnection found this browser another device than it knew, as when a
  // link opened in another tab signed it in again: what was kept for the earlier one is stale.
  readonly reassigned: Store<number>
  readonly close: () => void
}

const backoff = (attempt: number): number => Math.min(30_000, 1_000 * 2 ** Math.min(attempt, 5))

const unauthorizedWire = (error: unknown): WireError<"UNAUTHORIZED"> | undefined => {
  for (let each: unknown = error; each instanceof WireError; each = each.cause)
    if (hasCode(each, "UNAUTHORIZED")) return each
  return undefined
}

const unauthorized = (error: unknown): error is WireError =>
  unauthorizedWire(error) !== undefined

// The page is waiting on its runner: checking a sign-in it holds, or trading a code.
const asking = (state: PageState): boolean => state === "checking" || state === "signing-in"

const asked = (state: PageState): boolean =>
  state === "needs-sign-in" ||
  state === "code-refused" ||
  state === "signed-out-here" ||
  state === "sign-in-closed"

export const pageSession = (options: PageOptions): PageSession => {
  const { url, name, tabs } = options
  const connect = options.connect ?? ((each, { signal }) => connectRunner(each, { signal }))
  const retryMs = options.retryMs ?? backoff
  // Each connection to the own runner: by its cookie, unless the page reaches it another way.
  const socket = options.transport ?? ((): Transport => cookieSocket(url))
  const awayMs = options.awayMs ?? 10_000
  // Until the runner answers, the page checks the sign-in it may hold (a cookie, a phone's key).
  const state = createStore<PageState>("checking")
  // Over the tunnel: signed out while the computer couldn't be told, until it pairs again.
  const unheard = createStore(false)
  // Whether the last try to reach the computer failed its check, rather than found it away.
  const uncheckedLast = createStore(false)
  const movedLast = createStore(false)
  const pairFailed = createStore(false)
  let pairAttempt = 0
  const closedWhy = createStore<Closed | null>(null)
  const command = createStore<string | null>(null)
  void options.command?.().then(
    (said) => {
      if (!closed) command.update(() => said)
    },
    () => {},
  )
  const session = createStore(0)
  const reassigned = createStore(0)
  let closed = false
  // The own runner reached while the app wasn't running, for the app to start from; the one the
  // app runs on; and what stops watching it.
  let ready: Runner | undefined
  let current: Runner | undefined
  let stopEnd: (() => void) | undefined
  // A code being traded, kept to try again where the runner couldn't be reached.
  let pending: string | undefined
  // This browser's device on its own runner: the one its sign-in made, or the one the runner says
  // it is once connected (`devices.me`), as after a reload.
  let device: string | undefined
  let attempt = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const reaching = new AbortController()

  const clearPairError = () => {
    pairAttempt++
    pairFailed.update(() => false)
  }
  const resetTunnel = () => {
    clearPairError()
    options.tunnel?.reset?.()
  }
  const set = (next: PageState, why: Closed | null = null): void => {
    if (closed) return
    closedWhy.update(() => (next === "sign-in-closed" ? why : null))
    if (next !== "unreachable") uncheckedLast.update(() => false)
    if (next === "signed-in" || next === "checking") clearPairError()
    state.update(() => next)
  }
  // A sign-in became current: the app starts again on it.
  const begin = (): void => {
    // Signed in, here or by another tab: an earlier sign-out's unheard is old news.
    unheard.update(() => false)
    movedLast.update(() => false)
    set("signed-in")
    session.update((count) => count + 1)
  }

  const release = (): void => {
    stopEnd?.()
    stopEnd = undefined
    const held = [ready, current]
    ready = undefined
    current = undefined
    for (const each of held) void each?.close().catch(() => {})
  }

  // The runner refused the cookie: none was sent (never signed in here, or signed out in another
  // tab), or this device was signed out (revoked). `as` is the state to say instead, as after a
  // link the runner refused.
  const refused = (reason: string | undefined, as?: PageState): void => {
    release()
    set(as ?? (reason === "revoked" ? "signed-out-here" : "needs-sign-in"))
  }

  // Watches the runner the app runs on for a refusal once connected, as when this device is
  // signed out of it. Signed out, it tries the cookie once more first: a link opened in another
  // tab signs this browser in again as a new device, which replaces this one, and the cookie the
  // tabs share is the new device's by then. One that proves nothing says so as ever. Each
  // reconnection asks again which device this browser is: by then the shared cookie may be
  // another tab's new device, which the reconnection signed in as without a word. Away longer
  // than `awayMs`, as when its runner stops or stops letting others in, the page says it can't
  // reach it, as before it first could, and tries again by itself: once the runner answers, the
  // app starts again on it.
  const watchEnd = (runner: Runner): void => {
    stopEnd?.()
    const statuses = runner.watch()
    let stopped = false
    let away = false
    let gone: ReturnType<typeof setTimeout> | undefined
    stopEnd = () => {
      stopped = true
      clearTimeout(gone)
      void statuses.return?.()
    }
    void (async () => {
      for await (const status of statuses) {
        if (stopped) return
        if (status.state === "connected" && away) learn(runner)
        away = status.state !== "connected"
        // Connected again, or closed for good (refused, or the page too old for its runner,
        // which no retry mends): no longer waited out.
        if (!away || status.state === "closed") {
          clearTimeout(gone)
          gone = undefined
        } else if (status.state === "reconnecting" && gone === undefined)
          gone = setTimeout(() => {
            if (stopped || closed) return
            release()
            attempt = 0
            set("unreachable")
            schedule()
          }, awayMs)
        if (status.state !== "closed") continue
        const part = options.tunnel && outdated(status.error)
        if (part) {
          release()
          set(`${part}-outdated`)
          return
        }
        if (options.tunnel && moved(status.error)) {
          movedLast.update(() => true)
          refused("revoked")
          return
        }
        if (!unauthorized(status.error)) return
        if (options.tunnel || refusalOf(status.error) !== "revoked")
          refused(refusalOf(status.error))
        else {
          release()
          set("checking")
          void probe()
        }
        return
      }
    })().catch(() => {})
  }

  // Asks the runner which device this browser is (`devices.me`, revision 39 on), where it can say:
  // an answer that comes after a sign-out or another sign-in is no longer this browser's.
  let signIns = 0
  const learn = (runner: Runner): void => {
    if (!runner.supports("devices.me")) return
    const at = signIns
    void runner.devices
      .me()
      .then((answer) => {
        if (closed || !answer || at !== signIns) return
        const known = device
        device = answer.id
        if (known !== undefined && known !== answer.id) reassigned.update((count) => count + 1)
      })
      .catch(() => {})
  }

  // While this phone signs itself out (from Can't reach too): the page stops reaching its computer.
  let signingOut = false

  const schedule = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => void reach(), retryMs(attempt))
    attempt += 1
  }

  // Connects the own runner by the cookie, to show the app; or says why not (`as` where a refusal
  // should say something else), or tries again. Only while the page is signing in: a probe that
  // answers once the page has moved on (signed in, or asking) is left.
  const probe = async (as?: PageState, confirming = false): Promise<void> => {
    try {
      const runner = await connect(socket(), { signal: reaching.signal })
      if (closed || !asking(state.getSnapshot())) {
        void runner.close().catch(() => {})
        return
      }
      attempt = 0
      ready = runner
      learn(runner)
      begin()
    } catch (error) {
      if (closed || (!asking(state.getSnapshot()) && state.getSnapshot() !== "unreachable")) return
      // A refused wire credential needs one fresh encrypted check on that
      // host. Keep checking while the guest confirms a possible revocation.
      if (
        options.tunnel &&
        !confirming &&
        error instanceof WireError &&
        hasCode(error, "DISCONNECTED") &&
        unauthorized(error.cause)
      )
        return probe(as, true)
      const part = outdated(error)
      if (part) set(`${part}-outdated`)
      else if (options.tunnel && moved(error)) {
        movedLast.update(() => true)
        refused("revoked")
      } else if (unauthorized(error) && !(options.tunnel && hostRefused(error)))
        refused(refusalOf(unauthorizedWire(error)), as)
      else {
        set("unreachable")
        uncheckedLast.update(() => unchecked(error))
        schedule()
      }
    }
  }

  // Reaches the own runner while it couldn't be, or trades again a code a closed sign-in kept:
  // trades the pending code, or connects.
  const reach = async (): Promise<void> => {
    clearTimeout(timer)
    const now = state.getSnapshot()
    if (closed || signingOut || (now !== "unreachable" && now !== "sign-in-closed")) return
    if (pending !== undefined) await trade(pending)
    else {
      set("checking")
      await probe()
    }
  }

  const trade = async (code: string): Promise<void> => {
    pending = code
    set("signing-in")
    try {
      if (!options.signIn) throw new Error("This page has no sign-in service.")
      device = await options.signIn(code, name)
      unheard.update(() => false)
    } catch (error) {
      if (closed) return
      const part = outdated(error)
      if (part) {
        pending = undefined
        set(`${part}-outdated`)
        return
      }
      if (error instanceof SignInClosed) {
        // The code stays good: the person retries once they fixed what closed it.
        set("sign-in-closed", error.reason)
        return
      }
      if (error instanceof CodeRefused) {
        // A link already used, opened again in a browser it signed in: the cookie still holds.
        pending = undefined
        await probe("code-refused")
      } else {
        // A connection that failed its check never reached the code, which runs out meanwhile:
        // it isn't traded again, and a fresh one is asked for once the computer is reached.
        if (unchecked(error)) pending = undefined
        set("unreachable")
        uncheckedLast.update(() => unchecked(error))
        schedule()
      }
      return
    }
    pending = undefined
    attempt = 0
    signIns += 1
    // A new device: whatever ran on the one before (a probe that answered meanwhile too) goes,
    // and the app starts again on this one.
    release()
    set("signing-in")
    tabs?.tell("signed-in")
    await probe()
  }

  // Another tab signed in, or out: the cookie they share changed.
  const stopTabs = tabs?.watch((news: TabNews) => {
    const now = state.getSnapshot()
    if (news === "signed-in" && (asked(now) || now === "unreachable")) {
      resetTunnel()
      pending = undefined
      attempt = 0
      clearTimeout(timer)
      set("checking")
      void probe()
    } else if (news === "signed-out" && now !== "needs-sign-in" && !now.endsWith("-outdated")) {
      resetTunnel()
      pending = undefined
      signIns += 1
      device = undefined
      clearTimeout(timer)
      release()
      set("needs-sign-in")
    }
  })

  const pair = (): void => {
    clearPairError()
    const attemptId = pairAttempt
    const failed = (error: unknown) => {
      if (closed || pairAttempt !== attemptId || state.getSnapshot() === "signed-in") return
      if (outdated(error) === "relay") {
        clearTimeout(timer)
        set("relay-outdated")
      } else pairFailed.update(() => true)
    }
    try {
      const action = options.tunnel?.pair()
      if (action) void action.catch(failed)
    } catch (error) {
      failed(error)
    }
  }

  // A sign-in link in the address, as the page was opened with or as one opened in this tab
  // later: traded at once, and taken out of the address so a reload or a bookmark doesn't send it
  // again. With none, the page signs in by the cookie it may hold.
  const takeLink = (): boolean => {
    const linked = options.fragment?.read() ?? ""
    if (!linked.startsWith(`#${signInFragment}`)) return false
    options.fragment?.strip()
    if (pending !== undefined && state.getSnapshot() === "signing-in") return true
    // Signed in already: a link opened again adds nothing, and the app keeps running.
    if (state.getSnapshot() === "signed-in") return true
    const code = readSignInCode(linked)
    if (code) void trade(code)
    else {
      // No code in it: refused, unless the cookie already signs this browser in, which is
      // checked without the code form.
      set("checking")
      void probe("code-refused")
    }
    return true
  }
  if (!takeLink()) void probe()
  const stopLinks = options.fragment?.watch?.(() => void takeLink())

  return {
    state,
    closed: closedWhy,
    command,
    session,
    signIn: (text) => {
      if (options.tunnel) return pair()
      if (asking(state.getSnapshot())) return
      const code = readSignInCode(text)
      if (code) void trade(code)
      else set("code-refused")
    },
    signInAgain: () => {
      if (state.getSnapshot() !== "signed-out-here") return
      if (options.tunnel) pair()
      else set("needs-sign-in")
    },
    retry: () => {
      const now = state.getSnapshot()
      // Nothing here mends an outdated relay or computer: the page loads again, for the client the
      // relay serves now and a fresh guest.
      if (now === "relay-outdated" || now === "computer-outdated") return options.tunnel?.reload()
      if (now !== "unreachable" && now !== "sign-in-closed") return
      attempt = 0
      void reach()
    },
    signOut: async () => {
      if (options.tunnel?.requestUnpair?.()) return
      // Its own refusal, as the revoke ends the connection, is this sign-out's, not news.
      stopEnd?.()
      stopEnd = undefined
      signingOut = true
      clearTimeout(timer)
      let answer: Awaited<ReturnType<PageOptions["signOut"]>>
      try {
        answer = await options.signOut()
      } catch (error) {
        // Not signed out: the app runs on as it was, or the page goes on reaching its computer,
        // and the person is told.
        if (current) watchEnd(current)
        if (state.getSnapshot() === "unreachable") schedule()
        throw error
      } finally {
        signingOut = false
      }
      resetTunnel()
      unheard.update(() => answer?.told === false)
      pending = undefined
      signIns += 1
      device = undefined
      clearTimeout(timer)
      release()
      set("needs-sign-in")
      tabs?.tell("signed-out")
    },
    connect: async (signal) => {
      let runner = ready
      ready = undefined
      if (!runner)
        try {
          runner = await connect(socket(), { signal })
        } catch (error) {
          const part = outdated(error)
          if (part) set(`${part}-outdated`)
          else if (options.tunnel && moved(error)) {
            movedLast.update(() => true)
            refused("revoked")
          } else if (options.tunnel && hostRefused(error)) {
            set("unreachable")
            schedule()
          } else if (unauthorized(error)) refused(refusalOf(error))
          else if (!signal.aborted && !(error instanceof WireError && hasCode(error, "CLOSED"))) {
            set("unreachable")
            schedule()
          }
          throw error
        }
      current = runner
      watchEnd(runner)
      learn(runner)
      return runner
    },
    current: () => current,
    device: () => device,
    ...(options.tunnel && {
      tunnel: {
        pair,
        pairFailed,
        unheard,
        unchecked: uncheckedLast,
        moved: movedLast,
        ...(options.tunnel.targetName && { targetName: options.tunnel.targetName }),
      },
    }),
    reassigned,
    close: () => {
      closed = true
      clearTimeout(timer)
      reaching.abort()
      stopTabs?.()
      stopLinks?.()
      release()
    },
  }
}
