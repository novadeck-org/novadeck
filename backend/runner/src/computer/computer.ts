import { randomUUID } from "node:crypto"

import type { ComputerState } from "@novadeck/protocol"

import type { Binding } from "../harnesses/bindings.js"
import { noticeText } from "../messaging/notice-format.js"
import type { Call } from "../shell/reports.js"
import type { Approvals } from "../terminals/approvals.js"
import { callerOf } from "../terminals/callers.js"
import { LatestFeed } from "../workspaces/settings-feed.js"
import { perform, request } from "./actions.js"
import { Desktop } from "./desktop.js"

type Terminal = {
  token: string
  terminal: { exiting: boolean }
  summary: { id: string; handle: string; sessionId: string }
  bound: { binding: Binding; activity: { state: "working" | "idle" } } | null
  closed: boolean
  hibernating?: boolean | undefined
}

type Host = {
  records(): ReadonlyMap<string, Terminal>
  approvals(): Approvals
  stopping(): boolean
  messaging(): { notice(id: string, text: string, options: { always: true }): unknown }
}

type Grant = { binding: Binding; approved: boolean }
type Holder = NonNullable<ComputerState["holder"]> & {
  lease: string
  busy: boolean
  seen: boolean
  working: boolean
  opening?: ((reason?: string) => void) | undefined
  stopKey?: string
  timer?: NodeJS.Timeout
}

const no = (reason: string) => ({ ok: false, reason })
const sharing = {
  ok: true,
  text: "The desktop is asking the user to share the screen. No actions ran. A notice will say when it's ready.",
}
const stopped = "Computer use stopped."
const current = (record: Terminal | undefined, grant: Grant) => {
  if (!record || record.closed || record.hibernating || record.terminal.exiting) return false
  const binding = record.bound?.binding
  const before = grant.binding
  return (
    binding?.agent === before.agent &&
    binding.sessionId === before.sessionId &&
    binding.instance === before.instance
  )
}

/** Grants last for a bound session. Only the holder has an open desktop. */
export class Computer {
  private on = false
  private readonly grants = new Map<string, Grant>()
  private holder: Holder | undefined

  constructor(private readonly host: Host) {}

  readonly state = new LatestFeed<ComputerState>(() => {
    const holder = this.holder
    return Promise.resolve({
      available: this.desktop.available,
      ...(holder?.stopKey && { stopKey: holder.stopKey }),
      holder: holder ? { terminalId: holder.terminalId, handle: holder.handle } : null,
    })
  })

  readonly desktop = new Desktop({
    shortcut: (lease, stopKey) => {
      if (this.holder?.lease !== lease) return
      this.holder.stopKey = stopKey
      void this.state.changed()
    },
    connected: () => void this.state.changed(),
    disconnected: () => {
      for (const [id, grant] of this.grants) if (!grant.approved) this.forget(id)
      this.stop("Novadeck lost its connection to the desktop.", false)
      void this.state.changed()
    },
    ready: (lease) => {
      if (this.holder?.lease === lease) this.holder.opening?.()
    },
    stopped: (lease, reason, revoked) => {
      if (this.holder?.lease === lease) this.stop(reason, revoked)
    },
  })

  get offered() {
    return this.on && this.desktop.available && !this.host.stopping()
  }

  switched(on: boolean) {
    this.on = on
    if (!on) this.reset()
  }

  private reset() {
    for (const id of this.grants.keys()) this.forget(id)
  }

  private tell(id: string, facts: string) {
    if (!this.host.stopping())
      this.host.messaging().notice(id, noticeText("Terminals", { facts }), { always: true })
  }

  private ask(record: Terminal, binding: Binding, why?: string) {
    const { id, sessionId } = record.summary
    const approvals = this.host.approvals()
    if (approvals.refusal(id, id))
      return no("A request from this terminal is waiting for the user.")
    const grant = { binding, approved: false }
    this.grants.set(id, grant)
    approvals.request(
      { from: id, terminalId: id, sessionId, action: { type: "computer" }, why },
      (outcome) => {
        if (this.grants.get(id) !== grant) return
        if (!current(this.host.records().get(id), grant)) {
          this.grants.delete(id)
          return
        }
        if (outcome === "confirmed" && this.offered) {
          grant.approved = true
          this.tell(id, "The user allowed this agent session to use the computer.")
        } else {
          this.grants.delete(id)
          this.tell(
            id,
            outcome === "declined"
              ? "The user declined computer use."
              : "The request to use the computer ended without approval.",
          )
        }
      },
    )
    return {
      ok: true,
      text: "Novadeck asked the user to allow computer use for this agent session. No actions ran. A notice will say how they answered.",
    }
  }

  private idle(holder: Holder) {
    if (this.holder !== holder || holder.opening) return
    holder.timer = setTimeout(() => this.release(), 60_000)
    holder.timer.unref()
  }

  // The system picker can outlive a tool call. No actions are queued behind it.
  private open(holder: Holder) {
    return new Promise<typeof sharing | ReturnType<typeof no> | undefined>((resolve) => {
      let waiting = true
      const answer = setTimeout(() => {
        waiting = false
        resolve(sharing)
      }, 15_000)
      const timeout = setTimeout(
        () => this.stop("Screen sharing took too long to open.", false),
        120_000,
      )
      holder.opening = (reason) => {
        clearTimeout(answer)
        clearTimeout(timeout)
        holder.opening = undefined
        if (waiting) resolve(reason ? no(reason) : undefined)
        else if (!reason) {
          this.tell(holder.terminalId, "The desktop is ready. No actions ran.")
          this.idle(holder)
        }
      }
      this.desktop.open(holder.lease)
    })
  }

  async call(call: Call) {
    const record = callerOf(this.host.records(), call)
    if (!record?.bound || record.closed || record.hibernating)
      return no("Computer use needs a running agent session in this terminal.")
    if (!this.offered) return no("Computer use isn't available here.")
    const parsed = request.safeParse(call.request)
    if (!parsed.success) return no("Invalid computer actions. " + parsed.error.issues[0]?.message)
    const { terminalId } = call
    const { handle } = record.summary
    this.changed(record)
    if (this.holder && this.holder.terminalId !== terminalId)
      return no(`@${this.holder.handle} is using the computer.`)
    const grant = this.grants.get(terminalId)
    if (!grant) return this.ask(record, record.bound.binding, parsed.data.why)
    if (!grant.approved) return no("Novadeck is waiting for the user's answer. No actions ran.")
    if (this.holder?.opening) return sharing
    if (this.holder?.busy) return no("This terminal already has a computer action under way.")
    const holder: Holder = this.holder ?? {
      terminalId,
      handle,
      lease: randomUUID(),
      busy: false,
      seen: false,
      working: record.bound.activity.state === "working",
    }
    holder.busy = true
    clearTimeout(holder.timer)
    const end = Date.now() + 18_000
    try {
      if (!this.holder) {
        this.holder = holder
        void this.state.changed()
        const answer = await this.open(holder)
        if (answer) return answer
        if (this.holder !== holder) return no(stopped)
      }
      const result = await perform(
        parsed.data.actions,
        {
          seen: holder.seen,
          active: () => this.holder === holder,
          act: (action, deadline) => this.desktop.act(holder.lease, action, deadline),
        },
        end,
      )
      if (result.picture) holder.seen = true
      return result
    } finally {
      holder.busy = false
      this.idle(holder)
    }
  }

  changed(record: Terminal) {
    const id = record.summary.id
    const grant = this.grants.get(id)
    if (!grant) return
    if (!current(record, grant)) this.forget(id)
    else if (this.holder?.terminalId === id) {
      const working = record.bound?.activity.state === "working"
      if (!working && this.holder.working && !this.holder.opening) this.release()
      else this.holder.working = working
    }
  }

  forget(id: string) {
    if (!this.grants.delete(id)) return
    this.host.approvals().withdrawComputer(id)
    if (this.holder?.terminalId === id) this.release()
  }

  stop(reason = stopped, revoked = true) {
    if (!this.holder) return
    const { terminalId } = this.holder
    if (revoked) this.grants.delete(terminalId)
    this.release(reason)
    this.tell(
      terminalId,
      revoked
        ? reason + " This agent session no longer has permission to use the computer."
        : reason,
    )
  }

  private release(reason = stopped) {
    const holder = this.holder
    if (!holder) return
    this.holder = undefined
    clearTimeout(holder.timer)
    holder.opening?.(reason)
    this.desktop.stop(holder.lease, reason)
    void this.state.changed()
  }
}
