import { generateKeyPairSync, verify } from "node:crypto"

import { context, describe, expect, it } from "../test"
import {
  apiToken,
  buildNumber,
  configProblems,
  entitlementProblems,
  infoProblems,
  withTeam,
} from "./main.ts"

// The checks the iPhone app's release lane holds a built app to (main.ts), on
// what codesign, plutil and the app's files would give them. The Mac runs them for real: the
// release on the IPA it uploads, every pull request to the iOS project on its Release archive.

const team = "ABCDE12345"

describe("a release's build number", () => {
  it("is major × 1000000 + minor × 1000 + patch, as Android's versionCode", () => {
    expect(buildNumber("1.21.3")).toBe("1021003")
    expect(buildNumber("0.0.1")).toBe("1")
    expect(buildNumber("2.0.0")).toBe("2000000")
  })

  it("grows with every later version", () => {
    const versions = ["0.9.999", "1.0.0", "1.0.1", "1.1.0", "1.999.999", "2.0.0"]
    const numbers = versions.map((version) => Number(buildNumber(version)))
    expect(numbers.toSorted((a, b) => a - b)).toEqual(numbers)
    expect(new Set(numbers).size).toBe(numbers.length)
  })

  it("isn't there for a part of 1000 or more, a prerelease or anything not a version", () => {
    for (const version of [
      "1.1000.0",
      "1.0.1000",
      "1000.0.0",
      "1.2.0-rc.1",
      "1.2",
      "v1.2.3",
      "01.2.3",
      "",
    ])
      expect(() => buildNumber(version), version).toThrow("isn't a release version")
  })
})

describe("the entitlements of a release", () => {
  const signed = {
    "application-identifier": `${team}.dev.novadeck.app`,
    "com.apple.developer.team-identifier": team,
    "keychain-access-groups": [`${team}.dev.novadeck.app`],
    "get-task-allow": false,
    "beta-reports-active": true,
  }

  it("are its id, its team and its pinned Keychain group, with what an App Store profile adds", () => {
    expect(entitlementProblems(signed, team, true)).toEqual([])
    const { "get-task-allow": _debug, "beta-reports-active": _beta, ...bare } = signed
    expect(entitlementProblems(bare, team, true)).toEqual([])
  })

  it("are never debuggable", () => {
    expect(entitlementProblems({ ...signed, "get-task-allow": true }, team, true)).toEqual([
      "The app is debuggable: get-task-allow is true, so a debugger and Safari's inspector can attach.",
    ])
  })

  it("hold nothing more", () => {
    expect(
      entitlementProblems(
        { ...signed, "com.apple.developer.associated-domains": ["applinks:x"] },
        team,
        true,
      ),
    ).toEqual(["The app holds an entitlement it may not: com.apple.developer.associated-domains."])
  })

  it("keep the Keychain group pinned: another team's, the wildcard or a second group fails", () => {
    for (const groups of [
      ["ZZZZZ99999.dev.novadeck.app"],
      [`${team}.*`],
      [`${team}.dev.novadeck.app`, `${team}.dev.novadeck.other`],
      [],
    ])
      expect(
        entitlementProblems({ ...signed, "keychain-access-groups": groups }, team, true),
        groups.join(),
      ).toEqual([
        `The app's keychain-access-groups is ${JSON.stringify(groups)}; it must be ${JSON.stringify([`${team}.dev.novadeck.app`])}.`,
      ])
    const { "keychain-access-groups": _groups, ...none } = signed
    expect(entitlementProblems(none, team, true)).toEqual([
      `The app has no keychain-access-groups entitlement; it must be ${JSON.stringify([`${team}.dev.novadeck.app`])}.`,
    ])
  })

  it("name the release's own id and team", () => {
    expect(
      entitlementProblems(
        { ...signed, "application-identifier": `${team}.dev.novadeck.beta` },
        team,
        true,
      ),
    ).toHaveLength(1)
    expect(
      entitlementProblems(
        { ...signed, "com.apple.developer.team-identifier": "ZZZZZ99999" },
        team,
        true,
      ),
    ).toHaveLength(1)
    const { "application-identifier": _id, ...noId } = signed
    expect(entitlementProblems(noId, team, true)).toEqual([
      `The app has no application-identifier entitlement; it must be "${team}.dev.novadeck.app".`,
    ])
  })

  context("of an archive that isn't signed", () => {
    it("are read from the project's file with the team put in, as Xcode does", () => {
      expect(
        withTeam({ "keychain-access-groups": ["$(DEVELOPMENT_TEAM).dev.novadeck.app"] }, team),
      ).toEqual({ "keychain-access-groups": [`${team}.dev.novadeck.app`] })
      expect(withTeam({ a: ["${DEVELOPMENT_TEAM}.x"] }, team)).toEqual({ a: [`${team}.x`] })
    })

    it("are the project's group, without the id and team a profile adds", () => {
      expect(
        entitlementProblems(
          { "keychain-access-groups": [`${team}.dev.novadeck.app`] },
          team,
          false,
        ),
      ).toEqual([])
      expect(entitlementProblems(signed, team, false)).toEqual([])
      expect(
        entitlementProblems({ "keychain-access-groups": [".dev.novadeck.app"] }, team, false),
      ).toHaveLength(1)
      expect(entitlementProblems({}, team, false)).toHaveLength(1)
    })
  })
})

describe("the Info.plist of a release", () => {
  const info = {
    CFBundleIdentifier: "dev.novadeck.app",
    CFBundleShortVersionString: "1.21.3",
    CFBundleVersion: "1021003",
    ITSAppUsesNonExemptEncryption: false,
  }

  it("names the app, the release's version and its build number, and declares no encryption", () => {
    expect(infoProblems(info, "1.21.3")).toEqual([])
  })

  it("fails for the project's own placeholder version, or another app", () => {
    expect(
      infoProblems({ ...info, CFBundleShortVersionString: "1.0", CFBundleVersion: "1" }, "1.21.3"),
    ).toEqual([
      'The app\'s CFBundleShortVersionString is "1.0"; it must be "1.21.3".',
      'The app\'s CFBundleVersion is "1"; it must be "1021003".',
    ])
    expect(
      infoProblems({ ...info, CFBundleIdentifier: "dev.novadeck.beta" }, "1.21.3"),
    ).toHaveLength(1)
    const { ITSAppUsesNonExemptEncryption: _encryption, ...undeclared } = info
    expect(infoProblems(undeclared, "1.21.3")).toHaveLength(1)
  })
})

describe("the Capacitor config a release carries", () => {
  it("leaves web view inspection to the build, which is off in Release, or turns it off", () => {
    expect(
      configProblems({
        appId: "dev.novadeck.app",
        ios: { limitsNavigationsToAppBoundDomains: true },
      }),
    ).toEqual([])
    expect(
      configProblems({ appId: "dev.novadeck.app", ios: { webContentsDebuggingEnabled: false } }),
    ).toEqual([])
  })

  it("never turns it on", () => {
    expect(
      configProblems({ appId: "dev.novadeck.app", ios: { webContentsDebuggingEnabled: true } }),
    ).toEqual([
      "The app's Capacitor config turns web view inspection on (ios.webContentsDebuggingEnabled is true).",
    ])
    expect(
      configProblems({ appId: "dev.novadeck.app", ios: { webContentsDebuggingEnabled: "yes" } }),
    ).toHaveLength(1)
  })

  it("is the app's own", () => {
    expect(configProblems({ appId: "com.example" })).toHaveLength(1)
  })
})

describe("a token for App Store Connect", () => {
  it("is an ES256 JWT for the key and issuer, good for ten minutes", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
    const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString()
    const token = apiToken(pem, "KEY123", "issuer-uuid", 1_700_000_000_500)
    const [head = "", body = "", signature = ""] = token.split(".")
    const decode = (part: string): unknown => JSON.parse(Buffer.from(part, "base64url").toString())
    expect(decode(head)).toEqual({ alg: "ES256", kid: "KEY123", typ: "JWT" })
    expect(decode(body)).toEqual({
      iss: "issuer-uuid",
      iat: 1_700_000_000,
      exp: 1_700_000_600,
      aud: "appstoreconnect-v1",
    })
    const raw = Buffer.from(signature, "base64url")
    expect(raw).toHaveLength(64)
    expect(
      verify(
        "sha256",
        Buffer.from(`${head}.${body}`),
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        raw,
      ),
    ).toBe(true)
  })
})
