import { describe, expect, it } from "vitest"

import { forgeNote, forgeOn, hostLine, type ForgeRow } from "./forge-rows"

const github: ForgeRow = {
  forge: "github",
  available: true,
  enabled: true,
  busy: false,
  hosts: [],
}

describe("a forge's note", () => {
  it("says nothing for a forge whose tool is installed, as the section names each tool", () => {
    expect(forgeNote(github)).toBeUndefined()
  })

  it("gives the last failure as an error, and the tool a missing forge needs", () => {
    expect(forgeNote({ ...github, error: "no token" })).toEqual({ text: "no token", error: true })
    expect(forgeNote({ ...github, forge: "gitlab", available: false })).toEqual({
      text: "Not installed. Needs glab",
      error: false,
    })
  })
})

describe("a forge's row", () => {
  it("is on once its tool is signed in to one of its hosts", () => {
    const signedIn = { host: "github.com", state: "signed-in" as const }
    const signedOut = { host: "ghe.acme.dev", state: "signed-out" as const }
    expect(forgeOn({ ...github, hosts: [signedOut, signedIn] })).toBe(true)
    expect(forgeOn({ ...github, hosts: [signedOut] })).toBe(false)
    expect(forgeOn({ ...github, available: false, hosts: [signedIn] })).toBe(false)
  })
})

describe("a host's line", () => {
  it("offers a signed-out host's command to sign in with, and shows a refused one's to read", () => {
    const fix = "glab auth login --hostname gitlab.com"
    expect(hostLine({ host: "gitlab.com", state: "signed-out", fix })).toEqual({
      host: "gitlab.com",
      state: "signed-out",
      words: "Signed out",
      signIn: fix,
      fix: undefined,
    })
    expect(hostLine({ host: "gitlab.com", state: "refused", fix })).toEqual({
      host: "gitlab.com",
      state: "refused",
      words: "Token refused",
      signIn: undefined,
      fix,
    })
  })

  it("has nothing to run for a signed-in host or one with no command", () => {
    expect(hostLine({ host: "github.com", state: "signed-in", fix: "gh auth login" })).toEqual({
      host: "github.com",
      state: "signed-in",
      words: "Signed in",
      signIn: undefined,
      fix: undefined,
    })
    expect(hostLine({ host: "x.dev", state: "signed-out" }).signIn).toBeUndefined()
  })
})
