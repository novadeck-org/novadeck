// The iPhone app's release lane (.github/workflows/release.yml, job iOS; dev-docs/release-signing.md,
// "The iPhone app"), and the Release archive every pull request to the iOS project builds
// (.github/workflows/mobile-ios.yml). Four commands, run with node: `plan` on Linux, the
// rest on the Mac.
//
//   main.ts build-number <version>
//     The build number (CFBundleVersion) of a release version: major × 1000000 + minor × 1000 +
//     patch, as the Android app's versionCode.
//   main.ts check --app <App.app> --team <team id> --version <version>
//                        [--entitlements <file>]
//     Holds a built app to what a release may ship (the workspace's architecture/mobile-rfc.md,
//     §3.2 and "A release requirement"): its id and version, the entitlements it is signed with,
//     exactly, none of them `get-task-allow`, and web view inspection left off. An app that
//     isn't signed (a pull request's archive) holds no entitlements, and Xcode writes none for it:
//     it is checked against the entitlements file its Release configuration names, given with
//     --entitlements, with the team put in as Xcode would.
//   main.ts uploaded --version <version> --key <AuthKey.p8> --key-id <id> --issuer <id>
//     Prints `true` when App Store Connect already has this version's build, and `false` when it
//     doesn't. A rerun of a release finds its build there and uploads nothing: Apple refuses a
//     build number it has. It fails when App Store Connect has no app of this bundle id.
//   main.ts plan --version <version> --key-id <id> --issuer <id>
//     Whether this release uploads the app (plan.ts): `upload=true` or `upload=false` into
//     $GITHUB_OUTPUT, and why into $GITHUB_STEP_SUMMARY and the log. It reads the key's text
//     from $APP_STORE_CONNECT_KEY, TestFlight's newest build from App Store Connect, and what
//     changed from the repository it runs in, whose HEAD is the release's commit.

import { execFileSync } from "node:child_process"
import { createPrivateKey, sign } from "node:crypto"
import { appendFileSync, existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"

import { changesSince, decide, type Newest } from "./plan.ts"

export const bundleId = "dev.novadeck.app"

const releaseVersion = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/

/**
 * The build number of a release version, as the Android app's versionCode: each part below 1000,
 * so a later version always has the larger number. Anything else, such as a prerelease suffix,
 * has none.
 */
export const buildNumber = (version: string): string => {
  const parts = releaseVersion.exec(version)
  if (!parts)
    throw new Error(`${version} isn't a release version (major.minor.patch, each below 1000).`)
  const [major, minor, patch] = parts.slice(1).map(Number) as [number, number, number]
  return String(major * 1_000_000 + minor * 1000 + patch)
}

/** The Keychain access group the app is pinned to: its team's prefix and its own id. */
export const keychainGroup = (team: string): string => `${team}.${bundleId}`

const teamId = /^[A-Z0-9]{10}$/

type Plist = Readonly<Record<string, unknown>>

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/**
 * What is wrong with the entitlements an app is signed with, or, for an app that isn't signed,
 * with those Xcode wrote for it. A signed app holds exactly its id, its team and its Keychain
 * group. Two more come from an App Store profile, and only with the value that profile gives
 * them: `get-task-allow` false (true is what lets a debugger, and Safari's inspector, attach) and
 * `beta-reports-active` true (TestFlight). Xcode adds the id and the team from the profile, so
 * the entitlements of an app that isn't signed may lack them.
 */
export const entitlementProblems = (
  entitlements: Plist,
  team: string,
  signed: boolean,
): string[] => {
  const required: Plist = {
    "keychain-access-groups": [keychainGroup(team)],
    ...(signed
      ? {
          "application-identifier": `${team}.${bundleId}`,
          "com.apple.developer.team-identifier": team,
        }
      : {}),
  }
  const optional: Plist = {
    ...(signed
      ? {}
      : {
          "application-identifier": `${team}.${bundleId}`,
          "com.apple.developer.team-identifier": team,
        }),
    "get-task-allow": false,
    "beta-reports-active": true,
  }
  const problems: string[] = []
  for (const [key, value] of Object.entries(required))
    if (!(key in entitlements))
      problems.push(`The app has no ${key} entitlement; it must be ${JSON.stringify(value)}.`)
  for (const [key, value] of Object.entries(entitlements)) {
    const wanted = key in required ? required[key] : optional[key]
    if (key === "get-task-allow" && value === true)
      problems.push(
        "The app is debuggable: get-task-allow is true, so a debugger and Safari's inspector can attach.",
      )
    else if (!(key in required) && !(key in optional))
      problems.push(`The app holds an entitlement it may not: ${key}.`)
    else if (!same(value, wanted))
      problems.push(
        `The app's ${key} is ${JSON.stringify(value)}; it must be ${JSON.stringify(wanted)}.`,
      )
  }
  return problems
}

/** What is wrong with the app's Info.plist: its id, and the version the release names. */
export const infoProblems = (info: Plist, version: string): string[] => {
  const wanted: Plist = {
    CFBundleIdentifier: bundleId,
    CFBundleShortVersionString: version,
    CFBundleVersion: buildNumber(version),
    // Export compliance: the app uses no encryption but the system's own (Info.plist).
    ITSAppUsesNonExemptEncryption: false,
  }
  return Object.entries(wanted)
    .filter(([key, value]) => !same(info[key], value))
    .map(
      ([key, value]) =>
        `The app's ${key} is ${JSON.stringify(info[key])}; it must be ${JSON.stringify(value)}.`,
    )
}

/**
 * What is wrong with the Capacitor config the app carries, for web view inspection. Capacitor sets
 * its web view's `isInspectable` from `ios.webContentsDebuggingEnabled`, and with no such key, on
 * in a DEBUG build alone (CAPInstanceDescriptor.swift). A computer's view never sets it, which
 * src/ios.test.ts holds the sources to, and WebKit leaves it off.
 */
export const configProblems = (config: Plist): string[] => {
  const problems: string[] = []
  if (config["appId"] !== bundleId)
    problems.push(
      `The app carries a Capacitor config for ${JSON.stringify(config["appId"])}, not ${bundleId}.`,
    )
  const ios = config["ios"]
  const debugging =
    typeof ios === "object" && ios !== null
      ? (ios as Plist)["webContentsDebuggingEnabled"]
      : undefined
  if (debugging !== undefined && debugging !== false)
    problems.push(
      `The app's Capacitor config turns web view inspection on (ios.webContentsDebuggingEnabled is ${JSON.stringify(debugging)}).`,
    )
  return problems
}

const plistAsJson = (file: string): Plist =>
  JSON.parse(
    execFileSync("plutil", ["-convert", "json", "-o", "-", file], { encoding: "utf8" }),
  ) as Plist

/** An entitlements file's values with its team put in, as Xcode does from DEVELOPMENT_TEAM. */
export const withTeam = (entitlements: Plist, team: string): Plist =>
  JSON.parse(JSON.stringify(entitlements).replace(/\$[({]DEVELOPMENT_TEAM[)}]/g, team)) as Plist

const signedEntitlements = (app: string): Plist | undefined => {
  try {
    execFileSync("codesign", ["--verify", "--strict", app], { stdio: "pipe" })
  } catch {
    return undefined
  }
  const xml = execFileSync("codesign", ["-d", "--entitlements", "-", "--xml", app], {
    encoding: "utf8",
  })
  if (xml.trim() === "") return {}
  return JSON.parse(
    execFileSync("plutil", ["-convert", "json", "-o", "-", "-"], { input: xml, encoding: "utf8" }),
  ) as Plist
}

const check = (app: string, team: string, version: string, entitlementsFile?: string): string[] => {
  if (!teamId.test(team))
    return [`${JSON.stringify(team)} isn't a team id: ten capitals and digits.`]
  if (!existsSync(join(app, "Info.plist"))) return [`No app at ${app}.`]
  const config = join(app, "capacitor.config.json")
  const problems = [
    ...infoProblems(plistAsJson(join(app, "Info.plist")), version),
    ...(existsSync(config)
      ? configProblems(JSON.parse(readFileSync(config, "utf8")) as Plist)
      : ["The app carries no capacitor.config.json: the shell wasn't synced into it."]),
  ]
  if (!existsSync(join(app, "public", "index.html")))
    problems.push("The app carries no shell: public/index.html is missing.")
  const signature = signedEntitlements(app)
  if (entitlementsFile === undefined) {
    if (signature === undefined)
      problems.push("The app isn't signed, or its signature doesn't verify.")
    else problems.push(...entitlementProblems(signature, team, true))
  } else {
    if (signature !== undefined)
      problems.push("The app is signed: check its signature's entitlements, not a file's.")
    if (!existsSync(entitlementsFile)) problems.push(`No entitlements file at ${entitlementsFile}.`)
    else
      problems.push(
        ...entitlementProblems(withTeam(plistAsJson(entitlementsFile), team), team, false),
      )
  }
  return problems
}

const base64url = (data: string | Buffer): string => Buffer.from(data).toString("base64url")

/** A token for the App Store Connect API, good for ten minutes. */
export const apiToken = (key: string, keyId: string, issuer: string, now = Date.now()): string => {
  const seconds = Math.floor(now / 1000)
  const head = base64url(JSON.stringify({ alg: "ES256", kid: keyId, typ: "JWT" }))
  const body = base64url(
    JSON.stringify({ iss: issuer, iat: seconds, exp: seconds + 600, aud: "appstoreconnect-v1" }),
  )
  const signature = sign("sha256", Buffer.from(`${head}.${body}`), {
    key: createPrivateKey(key),
    dsaEncoding: "ieee-p1363",
  })
  return `${head}.${body}.${base64url(signature)}`
}

const api = "https://api.appstoreconnect.apple.com/v1"

type Found = {
  data: {
    id: string
    attributes?: { bundleId?: string; uploadedDate?: string }
    relationships?: { preReleaseVersion?: { data?: { id: string } } }
  }[]
  included?: { type: string; id: string; attributes?: { version?: string } }[]
}

/** App Store Connect, read with `token`: a GET, and the app's own id there. */
const appStoreConnect = (token: string) => {
  const get = async (path: string): Promise<Found> => {
    const response = await fetch(`${api}${path}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(60_000),
    })
    if (!response.ok)
      throw new Error(
        `App Store Connect answered ${response.status} to ${path.split("?")[0]}: ${await response.text()}`,
      )
    return (await response.json()) as Found
  }
  const app = async (): Promise<string> => {
    const apps = await get(`/apps?filter[bundleId]=${bundleId}&fields[apps]=bundleId`)
    // The filter is the app's own id, but the answer is held to it too.
    const id = apps.data.find((each) => each.attributes?.bundleId === bundleId)?.id
    if (!id)
      throw new Error(
        `App Store Connect has no app ${bundleId}: create it there first (dev-docs/release-signing.md, "The iPhone app").`,
      )
    return id
  }
  return { get, app }
}

const uploaded = async (version: string, token: string): Promise<boolean> => {
  const { get, app: appId } = appStoreConnect(token)
  const app = await appId()
  const query = new URLSearchParams({
    "filter[app]": app,
    "filter[version]": buildNumber(version),
    "filter[preReleaseVersion.version]": version,
    "fields[builds]": "version",
    limit: "1",
  })
  return (await get(`/builds?${query.toString()}`)).data.length > 0
}

/**
 * TestFlight's newest build: the last uploaded that hasn't expired and that Apple hasn't
 * refused, with its version, or `undefined` where there is none.
 */
const newestBuild = async (token: string): Promise<Newest | undefined> => {
  const { get, app } = appStoreConnect(token)
  const query = new URLSearchParams({
    "filter[app]": await app(),
    "filter[expired]": "false",
    "filter[processingState]": "PROCESSING,VALID",
    sort: "-uploadedDate",
    limit: "1",
    include: "preReleaseVersion",
    "fields[builds]": "uploadedDate,preReleaseVersion",
    "fields[preReleaseVersions]": "version",
  })
  const found = await get(`/builds?${query.toString()}`)
  const build = found.data[0]
  if (!build) return undefined
  const versionId = build.relationships?.preReleaseVersion?.data?.id
  const version = found.included?.find(
    (each) => each.type === "preReleaseVersions" && each.id === versionId,
  )?.attributes?.version
  const uploadedDate = build.attributes?.uploadedDate
  if (!version || !uploadedDate)
    throw new Error(`App Store Connect answered build ${build.id} with no version or upload date.`)
  return { version, uploaded: new Date(uploadedDate) }
}

const main = async (args: string[]): Promise<void> => {
  const [command, ...rest] = args
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      app: { type: "string" },
      team: { type: "string" },
      version: { type: "string" },
      entitlements: { type: "string" },
      key: { type: "string" },
      "key-id": { type: "string" },
      issuer: { type: "string" },
    },
  })
  const need = (name: keyof typeof values): string => {
    const value = values[name]
    if (!value) throw new Error(`${command} needs --${name}.`)
    return value
  }
  if (command === "build-number" && positionals[0]) {
    process.stdout.write(`${buildNumber(positionals[0])}\n`)
  } else if (command === "check") {
    const version = need("version")
    const problems = check(need("app"), need("team"), version, values.entitlements)
    for (const problem of problems) console.error(`::error::${problem}`)
    if (problems.length > 0) process.exit(1)
    console.log(
      `The app is ${bundleId} ${version} (${buildNumber(version)}), with exactly its entitlements, none debuggable, and web view inspection off.`,
    )
  } else if (command === "uploaded") {
    const token = apiToken(readFileSync(need("key"), "utf8"), need("key-id"), need("issuer"))
    process.stdout.write(`${await uploaded(need("version"), token)}\n`)
  } else if (command === "plan") {
    const key = process.env.APP_STORE_CONNECT_KEY
    if (!key || !values["key-id"] || !values.issuer)
      throw new Error(
        'plan needs the ios-signing environment\'s APP_STORE_CONNECT_KEY, APP_STORE_CONNECT_KEY_ID and APP_STORE_CONNECT_ISSUER_ID (dev-docs/release-signing.md, "The iPhone app").',
      )
    const version = need("version")
    const newest = await newestBuild(apiToken(key, need("key-id"), need("issuer")))
    const [root, head] = execFileSync("git", ["rev-parse", "--show-toplevel", "HEAD"], {
      encoding: "utf8",
    })
      .trim()
      .split("\n") as [string, string]
    const plan = decide(version, newest, new Date(), (tag) => changesSince(root, tag, head))
    const title = plan.upload ? "Uploading the iPhone app" : "Not uploading the iPhone app"
    console.log(`${title}. ${plan.reason}`)
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, `upload=${plan.upload}\n`)
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${title}\n\n${plan.reason}\n`)
  } else {
    throw new Error("usage: main.ts build-number <version> | check … | uploaded … | plan …")
  }
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2))
  } catch (error) {
    // On stderr: a caller takes stdout as the command's answer.
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
