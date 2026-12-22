import type { MachineLink, MachinePoolView, PoolRunnerRef } from "@novadeck/core/machine-links"

import { phonesText } from "./tunnel-words"

type Member = MachinePoolView["members"][number]
export type Confirmation = MachinePoolView["confirmations"][number]
export type MachineEntry = {
  readonly id: string
  readonly word: string
  readonly link?: MachineLink
  readonly member?: Member
  readonly through?: string
  readonly away?: boolean
  readonly confirmation?: Confirmation
}

// Keep link order and the local word for a direct link. A second route to
// the same runner doesn't make a second row. Nest no lists: show machines
// reached through a link immediately after it, including while it is away.
export const machineRows = (
  links: readonly MachineLink[],
  view: MachinePoolView | null,
): MachineEntry[] => {
  const members = new Map(view?.members.map((member) => [member.runner.id, member]))
  if (view) members.delete(view.self.id)
  const direct = links.map((link) => {
    const member = members.get(link.id)
    members.delete(link.id)
    const confirmation = view?.confirmations.find((row) => row.peer === link.id)
    return {
      id: link.id,
      word: link.word,
      link,
      ...(member && { member }),
      ...(confirmation && { confirmation }),
    }
  })
  const rows: MachineEntry[] = []
  for (const entry of direct) {
    rows.push(entry)
    for (const [id, member] of members) {
      if (member.through !== entry.id) continue
      rows.push({
        id,
        word: member.runner.name,
        member,
        through: entry.word,
        away: member.away || entry.link.state !== "connected",
      })
      members.delete(id)
    }
  }
  for (const [id, member] of members) rows.push({ id, word: member.runner.name, member })
  return rows
}

type Note = { readonly text: string; readonly muted?: boolean }
export const phoneNote = (
  { link, word, member, confirmation }: MachineEntry,
  self?: PoolRunnerRef,
): Note | null => {
  if (confirmation) {
    const here = confirmation.joining === self?.id
    const count = confirmation.phones
    return {
      muted: true,
      text: `Confirm to share device access. You'll need to pair ${phonesText(count)} again on ${here ? "this computer" : word}.`,
    }
  }
  const blocking = link?.blocking ?? member?.blocking
  switch (member?.pool ?? link?.pool) {
    case "pending":
      return blocking
        ? {
            muted: true,
            text: `Your paired devices reach ${word} once Novadeck is open on ${blocking.name}.`,
          }
        : { muted: true, text: `Your paired devices don't reach ${word} yet.` }
    case "link-again":
      return { text: `Link ${word} again to reach it from your paired devices.` }
    case "sharing-settings": {
      // Only the two endpoints can report this. Revision 54 didn't say which one.
      const where = !blocking
        ? `here and on ${word}`
        : blocking.id === link?.id
          ? `on ${word}`
          : "here"
      return { text: `Novadeck can't read its sharing settings. Update Novadeck ${where}.` }
    }
    case "machines-off":
      return {
        text: `Machines is off on ${word}. Turn it on there in Preferences → Machines so your paired devices can reach it.`,
      }
    case "member-limit":
      return {
        text: `Your paired devices can't reach ${word}. Remove a machine to make room. Novadeck tries again automatically.`,
      }
    case "admission-full":
      return {
        text: `Too many machines are joining at once. Novadeck tries again automatically.`,
      }
    case "outdated":
      return {
        text: `Your paired devices can't reach ${word} until you update Novadeck ${blocking && blocking.id !== link?.id && blocking.id !== member?.runner.id ? (blocking.id === self?.id ? "here" : "on " + blocking.name) : "there"}.`,
      }
    case "insecure-link":
      if (!link?.url?.startsWith("ws://"))
        return {
          text: `Your paired devices can't reach ${word} over this link. Link it again using an https address.`,
        }
      return {
        text: `Your paired devices can't reach ${word} over ws://. Give it an https address, then link it again.`,
      }
    case "slot-full":
      return {
        text: `The relay has no room for another machine, so your paired devices can't reach ${word}. Novadeck tries again in an hour.`,
      }
    case "merge-required":
      return {
        text: `${word} already shares paired devices with other machines. To link it alone, choose Forget paired devices on ${word} and leave the others out.`,
      }
    case "update-relay":
      return {
        text: `Novadeck's relay needs an update. Paired devices can reach ${word} after the update.`,
      }
    case "conflict":
      return {
        text: `Your paired devices can't reach ${word}. Check Connect a device on both machines, then link them again.`,
      }
    default:
      return null
  }
}
