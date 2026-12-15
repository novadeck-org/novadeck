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
  personSaidAt?: number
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

type Permission = { binding: Binding } & (
  | { state: "waiting" | "approved" }
  | { state: "refused"; at: number; reason: string }
)
type Holder = NonNullable<ComputerState["holder"]> & {
  lease: string
  ended?: string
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
const revokedByUser = "The user stopped computer use and took back this session's permission."
const switchedOff = "The user turned off computer use and took back this session's permission."
const declined = "The user declined computer use for this agent session."
const current = (record: Terminal | undefined, permission: Permission) => {
  if (!record || record.closed || record.hibernating || record.terminal.exiting) return false
  const binding = record.bound?.binding
  const before = permission.binding
  return (
    binding?.agent === before.agent &&
    binding.sessionId === before.sessionId &&
    binding.instance === before.instance
  )
}

/** Grants last for a bound session. Only the holder has an open desktop. */
export class Computer {
  private on = false
  private readonly permissions = new Map<string, Permission>()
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
      for (const [id, permission] of this.permissions)
        if (permission.state === "waiting") this.forget(id)
      this.stop("Novadeck lost its connection to the desktop.", false)
      void this.state.changed()
    },
    ready: (lease) => {
      if (this.holder?.lease === lease) this.holder.opening?.()
    },
    stopped: (lease, reason, revoked, keepHelper) => {
      if (this.holder?.lease === lease) this.stop(reason, revoked, keepHelper)
    },
  })

  get offered() {
    return this.on && this.desktop.available && !this.host.stopping()
  }

  switched(on: boolean) {
    if (this.on === on) return
    this.on = on
    if (on) return
    if (!this.holder) this.desktop.stop(null, switchedOff, false)
    for (const [id, permission] of this.permissions) {
      if (permission.state === "refused") continue
      this.refuse(
        id,
        permission,
        permission.state === "waiting" ? "The user turned off computer use." : switchedOff,
      )
    }
  }

  private refuse(id: string, permission: Permission, reason: string) {
    this.permissions.set(id, {
      binding: permission.binding,
      state: "refused",
      at: Date.now(),
      reason,
    })
    if (permission.state === "waiting") this.host.approvals().withdrawComputer(id)
    if (this.holder?.terminalId === id) this.release(reason, false)
    this.tell(id, reason)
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
    const permission: Permission = { binding, state: "waiting" }
    this.permissions.set(id, permission)
    approvals.request(
      { from: id, terminalId: id, sessionId, action: { type: "computer" }, why },
      (outcome) => {
        if (this.permissions.get(id) !== permission) return
        if (!current(this.host.records().get(id), permission)) {
          this.permissions.delete(id)
          return
        }
        if (outcome === "confirmed" && this.offered) {
          permission.state = "approved"
          this.tell(id, "The user allowed this agent session to use the computer.")
        } else if (outcome === "declined") this.refuse(id, permission, declined)
        else {
          this.permissions.delete(id)
          this.tell(id, "The request to use the computer ended without approval.")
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
    holder.timer = setTimeout(() => this.release(stopped, true), 60_000)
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
    const { terminalId } = call
    this.changed(record)
    const permission = this.permissions.get(terminalId)
    if (permission?.state === "refused") return no(permission.reason)
    if (!this.offered) return no("Computer use isn't available here.")
    const parsed = request.safeParse(call.request)
    if (!parsed.success) return no("Invalid computer actions. " + parsed.error.issues[0]?.message)
    const { handle } = record.summary
    if (this.holder && this.holder.terminalId !== terminalId)
      return no(`@${this.holder.handle} is using the computer.`)
    if (!permission) return this.ask(record, record.bound.binding, parsed.data.why)
    if (permission.state === "waiting")
      return no("Novadeck is waiting for the user's answer. No actions ran.")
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
        if (holder.ended) return no(holder.ended)
      }
      const result = await perform(
        parsed.data.actions,
        {
          seen: holder.seen,
          ended: () => holder.ended,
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
    const permission = this.permissions.get(id)
    if (!permission) return
    if (!current(record, permission)) this.forget(id)
    else if (permission.state === "refused" && (record.personSaidAt ?? 0) > permission.at)
      this.permissions.delete(id)
    else if (this.holder?.terminalId === id) {
      const working = record.bound?.activity.state === "working"
      if (!working && this.holder.working && !this.holder.opening) this.release(stopped, true)
      else this.holder.working = working
    }
  }

  forget(id: string) {
    if (!this.permissions.delete(id)) return
    this.host.approvals().withdrawComputer(id)
    if (this.holder?.terminalId === id) this.release(stopped, true)
  }

  stop(reason = stopped, revoked = true, keepHelper = false) {
    if (!this.holder) {
      // A click on Stop can cross a turn end on its way from the UI.
      if (revoked) this.desktop.stop(null, reason, false)
      return
    }
    const { terminalId } = this.holder
    const permission = this.permissions.get(terminalId)
    if (revoked && permission) return this.refuse(terminalId, permission, revokedByUser)
    this.release(reason, !revoked && keepHelper)
    this.tell(terminalId, reason)
  }

  private release(reason: string, keepHelper: boolean) {
    const holder = this.holder
    if (!holder) return
    this.holder = undefined
    holder.ended = reason
    clearTimeout(holder.timer)
    holder.opening?.(reason)
    this.desktop.stop(holder.lease, reason, keepHelper)
    void this.state.changed()
  }
}
