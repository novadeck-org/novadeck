import type { Conversations } from "@novadeck/core/conversation"
import { computerBusy, type Backend } from "@novadeck/core/port"
import { createStore } from "@novadeck/core/store"
import type { DesktopApp } from "@novadeck/protocol/bridge"
import { hasCode, type Runner } from "@novadeck/runner-client"

// The desktop raises the flag in every page before the first input event. Capture it
// before queuing work: it may be down by the time the runner gets the call.
type Bridge = Pick<
  DesktopApp,
  "computerActing" | "computerRefused" | "trackComputer" | "onComputerDrain" | "onComputerActing"
>
export type ComputerInput = ReturnType<typeof computerInput>
export const computerInput = (app: Bridge) => {
  const acting = () => app.computerActing?.() === true
  const display = createStore(false)
  const refused = (reason: string): string => {
    app.computerRefused?.(reason)
    return reason
  }
  const person = (agent = acting()): string | undefined => {
    if (!agent) return undefined
    // The agent hears a fact, as the person's line would only have it try again.
    refused("Only the person can do this.")
    return acting()
      ? computerBusy
      : "An agent edited this message. Clear it and write your own answer."
  }

  const report = (error: unknown) => {
    if (hasCode(error, "CONFLICT", "PROMPT_REFUSED")) refused(error.message)
  }
  // Keep the rejection on the original promise, where the caller handles it.
  const input = <T>(
    runner: Pick<Runner, "supports">,
    agent: boolean,
    send: (by?: "agent") => Promise<T>,
  ): Promise<T> => {
    if (!agent) return send()
    if (!runner.supports("computer.watch"))
      return Promise.reject(
        new Error(refused("Update Novadeck on that computer before an agent can type there.")),
      )
    const work = send("agent")
    const tracked = work.then(() => {}, report)
    app.trackComputer?.(tracked)
    return work
  }

  const setting =
    <T>(set: (value: T) => void) =>
    (value: T) => {
      if (!person()) set(value)
    }

  // Check before an optimistic answer can remove a request or a switch can fan out.
  const protect = (backend: Backend): Backend => {
    const { approvals, computer, computerUse, shippingGate, agentMode } = backend
    return {
      ...backend,
      ...(computer && { computer: { ...computer, acting: display } }),
      ...(approvals && {
        approvals: { ...approvals, answer: (id, yes) => person() ?? approvals.answer(id, yes) },
      }),
      ...(computerUse && { computerUse: { ...computerUse, set: setting(computerUse.set) } }),
      ...(shippingGate && { shippingGate: { ...shippingGate, set: setting(shippingGate.set) } }),
      ...(agentMode && { agentMode: { ...agentMode, set: setting(agentMode.set) } }),
    }
  }

  const only =
    <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> => {
      const why = person()
      return why ? Promise.reject(new Error(why)) : call(...args)
    }
  // Wrap each connection before any of the cross-machine services gets it. Reads
  // (including the automatic listing and watches) and the computer's Stop are untouched.
  const access = (runner: Runner): Runner => {
    const { machines, listener, devices, tunnel } = runner
    return {
      ...runner,
      get status() {
        return runner.status
      },
      get identity() {
        return runner.identity
      },
      listener: { ...listener, set: only(listener.set) },
      devices: { ...devices, mint: only(devices.mint), invite: only(devices.invite) },
      tunnel: {
        ...tunnel,
        set: only(tunnel.set),
        invite: only(tunnel.invite),
        forget: only(tunnel.forget),
        forgetPlan: only(tunnel.forgetPlan),
        forgetPool: only(tunnel.forgetPool),
      },
      machines: {
        ...machines,
        invite: only(machines.invite),
        join: only(machines.join),
        remove: only(machines.remove),
        removePlan: only(machines.removePlan),
        removePool: only(machines.removePool),
        linkPlan: only(machines.linkPlan),
        confirmLink: only(machines.confirmLink),
        joinPlan: only(machines.joinPlan),
        joinPool: only(machines.joinPool),
        approve: only(machines.approve),
        rename: only(machines.rename),
        credential: only(machines.credential),
      },
    }
  }

  const chat = (
    runner: Pick<Runner, "supports">,
    calls: Conversations,
    { inbox = false } = {},
  ): Conversations => ({
    ...calls,
    computerActing: acting,
    send: (key, text, options) => {
      const { by, ...rest } = options ?? {}
      // The chat records the author when it queues a prompt with a ref. The Inbox
      // does the same before a nudge can wait for an interrupt. Only a direct
      // event can take its author from the desktop now.
      const captured = inbox || rest.ref !== undefined || rest.automatic
      const agent = by === "agent" || (!captured && acting())
      const why = options?.setAside?.length && person(agent)
      if (why) return Promise.reject(new Error(why))
      return input(runner, agent, (mark) =>
        calls.send(key, text, mark ? { ...rest, by: mark } : rest),
      )
    },
    interrupt: (key, options) => {
      const agent = acting()
      const why = options?.setAside?.length && person(agent)
      if (why) return Promise.reject(new Error(why))
      return input(runner, agent, (by) => calls.interrupt(key, options, by))
    },
    keys: (key, keys) => input(runner, acting(), (by) => calls.keys!(key, keys, by)),
    takeBox: (key) =>
      input(runner, acting(), (by) => calls.takeBox!(key, by)).catch(() => ({ words: null })),
    putBox: (key, text, by) =>
      input(runner, by === undefined ? acting() : by === "agent", (mark) =>
        calls.putBox!(key, text, mark),
      ).catch(() => false),
    clearBox: (key, seen) => input(runner, acting(), (by) => calls.clearBox!(key, seen, by)),
    answer: (key, request, answer, by) => {
      const why = person(by === "agent" || acting())
      return why ? Promise.reject(new Error(why)) : calls.answer(key, request, answer)
    },
  })

  const drain = (
    connected: () => readonly {
      readonly status: Runner["status"]
      readonly settings: { get: () => Promise<unknown> }
    }[],
  ) => {
    // Smooth only the message. An answer made between actions works immediately.
    let timer: ReturnType<typeof setTimeout> | undefined
    const show = (on: boolean) => {
      clearTimeout(timer)
      if (on) display.update(() => true)
      else timer = setTimeout(() => display.update(() => false), 250)
    }
    const unsubscribe = app.onComputerActing?.(show)
    show(acting())
    const stop = app.onComputerDrain?.(async () => {
      await Promise.all(
        connected()
          .filter((each) => each.status.state === "connected")
          .map(async (each) => {
            try {
              await each.settings.get()
            } catch (error) {
              if (each.status.state === "connected") throw error
            }
          }),
      )
    })
    return () => {
      clearTimeout(timer)
      unsubscribe?.()
      stop?.()
    }
  }
  return { acting, display, person, report, input, protect, only, access, chat, drain }
}
