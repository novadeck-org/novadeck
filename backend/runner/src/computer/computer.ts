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
  stopKey?: string
  timer?: NodeJS.Timeout
}

const no = (reason: string) => ({ ok: false, reason })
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
      this.reset()
      void this.state.changed()
    },
    stopped: (lease, reason) => {
      if (this.holder?.lease === lease) this.stop(reason)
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
    if (this.holder?.busy) return no("This terminal already has a computer action under way.")
    const holder: Holder = this.holder ?? {
      terminalId,
      handle,
      lease: randomUUID(),
      busy: false,
      seen: false,
    }
    this.holder = holder
    holder.busy = true
    clearTimeout(holder.timer)
    holder.timer = setTimeout(() => this.release(), 60_000)
    holder.timer.unref()
    void this.state.changed()
    try {
      const result = await perform(parsed.data.actions, {
        seen: holder.seen,
        active: () => this.holder === holder,
        act: (action, deadline) => this.desktop.act(holder.lease, action, deadline),
      })
      if (result.picture) holder.seen = true
      return result
    } finally {
      holder.busy = false
    }
  }

  changed(record: Terminal) {
    const id = record.summary.id
    const grant = this.grants.get(id)
    if (!grant) return
    if (!current(record, grant)) this.forget(id)
    else if (this.holder?.terminalId === id && record.bound?.activity.state === "idle")
      this.release()
  }

  forget(id: string) {
    if (!this.grants.delete(id)) return
    this.host.approvals().withdrawComputer(id)
    if (this.holder?.terminalId === id) this.release()
  }

  stop(reason = stopped) {
    if (!this.holder) return
    const { terminalId } = this.holder
    this.grants.delete(terminalId)
    this.release(reason)
    this.tell(
      terminalId,
      reason + " This agent session no longer has permission to use the computer.",
    )
  }

  private release(reason = stopped) {
    const holder = this.holder
    if (!holder) return
    this.holder = undefined
    clearTimeout(holder.timer)
    this.desktop.stop(holder.lease, reason)
    void this.state.changed()
  }
}
