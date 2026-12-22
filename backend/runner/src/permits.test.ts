import { contract } from "@novadeck/protocol"
import type { Permission, Principal, ProvenSession } from "@novadeck/wire/server"

import { mintForbidden } from "./devices/devices.js"
import { hostForbidden, linkScoped, permits, readSignInsForbidden } from "./permits.js"
import { describe, expect, it } from "./test.js"

// Every procedure of the contract, by dotted path, in the contract's order.
const procedures = (node: unknown, path: readonly string[] = []): string[] => {
  if (typeof node !== "object" || node === null) return []
  if ("~orpc" in node) return [path.join(".")]
  return Object.entries(node).flatMap(([key, inner]) => procedures(inner, [...path, key]))
}

const principals = {
  owner: { owner: true },
  device: { device: { id: "d1", name: "Phone" } },
  link: { link: { runnerId: "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a", name: "vps" } },
  invite: { invite: { id: "i1" } },
} satisfies Record<string, Principal>

// The procedures scoped to links, each answered `answer`.
const links = (answer: Permission): Record<string, Permission> =>
  Object.fromEntries([...linkScoped].map((path) => [path, answer]))

// What the app that started the runner calls (`host.*`), each answered `answer`.
const host = (answer: Permission): Record<string, Permission> => ({
  "host.transcriptKey": answer,
  "host.close": answer,
  "host.working": answer,
  "host.launch": answer,
  "host.computer": answer,
  "host.computerReply": answer,
})

// The tunnel's calls (`tunnel.*`), the owner's alone, each answered `answer`.
const tunnel = (answer: Permission): Record<string, Permission> => ({
  "tunnel.pairing": answer,
  "tunnel.get": answer,
  "tunnel.set": answer,
  "tunnel.invite": answer,
  "tunnel.forget": answer,
  "tunnel.forgetPlan": answer,
  "tunnel.forgetPool": answer,
  "tunnel.status": answer,
  "tunnel.watch": answer,
})

// What each principal is answered: `served` for every procedure but those `except` names. A new
// principal, or a rule, is one more row.
const rules: Record<
  keyof typeof principals,
  { readonly served: Permission; readonly except: Record<string, Permission> }
> = {
  // No one but a linked runner, or an invite, calls what links do.
  owner: { served: true, except: links(false) },
  device: {
    served: true,
    except: {
      "devices.mint": { forbidden: mintForbidden },
      // A device's own sign-in is the person's news, not its own to read (revision 48).
      "devices.readSignIns": { forbidden: readSignInsForbidden },
      // Who reaches this computer is its own app's to say.
      "listener.set": { forbidden: "Only Novadeck on this computer can change who reaches it." },
      "machines.joinPlan": { forbidden: hostForbidden },
      "machines.joinPool": { forbidden: hostForbidden },
      ...host({ forbidden: hostForbidden }),
      ...tunnel({ forbidden: hostForbidden }),
      ...links(false),
    },
  },
  // A link's greeting first; any other link procedure once it passed (below).
  link: {
    served: false,
    except: {
      ...links({ forbidden: "Say link.hello first." }),
      "link.pair": false,
      "link.hello": true,
    },
  },
  invite: { served: false, except: { "link.pair": true } },
}

const asked = (principal: Principal, path: string): Permission =>
  permits({ principal } as ProvenSession, path.split("."))

describe("what each principal may call", () => {
  it("walks the whole contract", () => {
    const all = procedures(contract)
    expect(all.length).toBeGreaterThan(100)
    expect(all).toContain("devices.mint")
    expect(all).toContain("projects.create")
    // The wire's handshake is never asked of: the gate covers only the app's procedures.
    expect(all).toContain("wire.handshake")
  })

  it("answers every procedure for each principal as its row says", () => {
    const all = procedures(contract).filter((path) => !path.startsWith("wire."))
    for (const [kind, principal] of Object.entries(principals)) {
      const { served, except } = rules[kind as keyof typeof principals]
      const answers = Object.fromEntries(all.map((path) => [path, asked(principal, path)] as const))
      const expected = Object.fromEntries(
        all.map((path) => [path, except[path] ?? served] as const),
      )
      expect({ kind, answers }).toEqual({ kind, answers: expected })
    }
  })

  it("names only procedures the contract has", () => {
    const all = new Set(procedures(contract))
    for (const { except } of Object.values(rules))
      for (const path of Object.keys(except)) expect(all).toContain(path)
  })

  it("marks every link.* procedure as a link's, and nothing else", () => {
    const all = procedures(contract)
    expect([...linkScoped].toSorted()).toEqual(
      all.filter((path) => path.startsWith("link.")).toSorted(),
    )
    expect(linkScoped).toContain("link.hello")
    expect(linkScoped).toContain("link.tunnel")
  })

  it("never serves a link an invite's call or the person's, even once its hello passed", () => {
    const session = { principal: principals.link } as ProvenSession
    expect(permits(session, ["link", "hello"], () => true)).toBe(true)
    expect(permits(session, ["link", "pair"], () => true)).toBe(false)
    expect(permits(session, ["projects", "list"], () => true)).toBe(false)
    expect(permits(session, ["machines", "invite"], () => true)).toBe(false)
  })

  it("lets a device link machines and ask for a credential on one, as the owner may", () => {
    for (const path of [
      "machines.invite",
      "machines.join",
      "machines.rename",
      "machines.remove",
      "machines.credential",
    ]) {
      expect(asked(principals.device, path)).toBe(true)
      expect(asked(principals.owner, path)).toBe(true)
    }
    // What a linked runner asks of this one is never the person's.
    expect(asked(principals.device, "link.device")).toBe(false)
    expect(asked(principals.owner, "link.device")).toBe(false)
  })

  it("lets the owner add and revoke devices, and a device only revoke, as before the gate", () => {
    expect(asked(principals.owner, "devices.mint")).toBe(true)
    expect(asked(principals.owner, "devices.revoke")).toBe(true)
    expect(asked(principals.device, "devices.mint")).toEqual({
      forbidden: "Only the owner's connection can add a device.",
    })
    // Which device it may revoke turns on the id it gives: `Devices.revoke` judges that.
    expect(asked(principals.device, "devices.revoke")).toBe(true)
    expect(asked(principals.device, "devices.list")).toBe(true)
  })

  it("lets only the owner mark sign-ins read, so a device can't hide its own", () => {
    expect(asked(principals.owner, "devices.readSignIns")).toBe(true)
    expect(asked(principals.device, "devices.readSignIns")).toEqual({
      forbidden: readSignInsForbidden,
    })
    // It still hears of them.
    expect(asked(principals.device, "devices.signIns")).toBe(true)
  })

  it("keeps what the app that started the runner calls to the owner", () => {
    for (const path of Object.keys(host(true))) {
      expect(asked(principals.owner, path)).toBe(true)
      expect(asked(principals.device, path)).toEqual({ forbidden: hostForbidden })
      expect(asked(principals.link, path)).toBe(false)
      expect(asked(principals.invite, path)).toBe(false)
    }
  })
})
