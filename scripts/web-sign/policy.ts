import { readFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"

import { buildId, publicKey, publicKeyOf, sameKey, verified, type PublicKey } from "./signature.ts"

// release.yml's check of a signed build against what the relay holds phones to
// (architecture/signed-builds-rfc.md, §2 and §5): the policy file on novadeck-link's `main`, and
// what the live relay says it serves. A release every updated phone would refuse shouldn't ship.
//
//   node scripts/web-sign/policy.ts --build <build> --signature <build.sig> --public-key <hex>
//
// While the live relay serves no policy, it only warns, and exits 0 whatever it finds. From the
// day the relay's `/version` carries one, what it finds fails the release. A signed build whose
// key the policy doesn't list is refused under `release` or a list of keys; under `any` it is
// served, but only as an unsigned build is. A release is held to more: its key is listed, so the
// relay takes it as signed under whichever mode it moves to.

/** Where the relay's policy is kept, and where the live relay says what it serves. */
export const policyUrl =
  "https://raw.githubusercontent.com/novadeck-org/novadeck-link/main/policy/relay.json"
// The relay answers at a slot's address, not the bare domain (as novadeck-link's deploy reads it).
export const versionUrl = "https://aaaaaaaaaaaaaaaaaaaaaaaaaa.novadeck.link/version"

/** A signed build, as release CI holds it. */
export type Signed = {
  readonly statement: Uint8Array
  readonly signature: Uint8Array
  readonly key: PublicKey
}

const numbers = (version: string): number[] | undefined => {
  const parts = /^(\d+)\.(\d+)\.(\d+)/.exec(version)
  return parts === null ? undefined : parts.slice(1).map(Number)
}

/** Whether `version` is older than `floor`, by their numbers; unknown for one that has none. */
export const below = (version: string, floor: string): boolean | undefined => {
  const [ours, theirs] = [numbers(version), numbers(floor)]
  if (ours === undefined || theirs === undefined) return undefined
  for (const [at, part] of ours.entries()) if (part !== theirs[at]) return part < theirs[at]!
  return false
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined

/**
 * Why phones on a relay under `policy` (the policy file, parsed) would refuse `build`, in
 * words; none when they'd take it. `live` is the live relay's `/version`, parsed, where it
 * could be read: the keys it says it serves must include the build's too.
 */
export const refusals = async (
  build: Signed,
  policy: unknown,
  live?: unknown,
): Promise<string[]> => {
  const file = record(policy)
  if (file === undefined) return ["The relay's policy isn't an object."]
  const keys = (Array.isArray(file.keys) ? file.keys : []).flatMap((entry) => {
    const { id, jwk } = record(entry) ?? {}
    return typeof id === "string" ? [{ id, jwk }] : []
  })
  const imported = await Promise.all(
    keys.map(async ({ id, jwk }) => ({ id, key: await publicKeyOf(jwk) })),
  )
  const matches = await Promise.all(
    imported.map(async ({ key }) => key !== undefined && (await sameKey(key, build.key))),
  )
  const listed = imported.find((_, at) => matches[at])
  if (listed === undefined || listed.key === undefined)
    return ["The policy lists no key this build is signed with."]
  const why: string[] = []
  if (!(await verified(listed.key, build.signature, build.statement)))
    why.push(`The signature doesn't verify under the policy's key ${listed.id}.`)
  if (Array.isArray(file.mode) && !file.mode.includes(listed.id))
    why.push(`The policy's mode doesn't serve builds signed with ${listed.id}.`)
  const stated = record(
    JSON.parse(Buffer.from(build.statement).toString("utf8").split("\n")[1] ?? "null"),
  )
  const version = typeof stated?.version === "string" ? stated.version : ""
  if (typeof file.floor === "string" && below(version, file.floor) !== false)
    why.push(`Version ${version} is under the policy's floor, ${file.floor}.`)
  const id = buildId(build.statement)
  if (Array.isArray(file.revoked) && file.revoked.includes(id))
    why.push(`The policy has withdrawn build ${id}.`)
  if (live !== undefined) {
    const served = record(record(live)?.policy)
    if (served === undefined) why.push("The live relay serves no policy.")
    else if (!Array.isArray(served.keys) || !served.keys.includes(listed.id))
      why.push(`The live relay doesn't serve key ${listed.id} yet.`)
  }
  return why
}

const read = async (url: string): Promise<unknown> => {
  const answer = await fetch(url, { signal: AbortSignal.timeout(20_000) })
  if (!answer.ok) throw new Error(`${url} answered ${answer.status}`)
  return answer.json()
}

/** What a check found: the reasons, and whether they hold the release back. */
export type Found = { readonly reasons: readonly string[]; readonly enforced: boolean }

/**
 * Every reason found now, read from the policy file and the live relay; a source that can't be
 * read is a reason too, as nothing was checked against it. Enforced once the live relay says
 * it serves a policy.
 */
export const check = async (build: Signed): Promise<Found> => {
  const live = await read(versionUrl).catch((error: unknown) => error as Error)
  const enforced = !(live instanceof Error) && record(record(live)?.policy) !== undefined
  const policy = await read(policyUrl).catch((error: unknown) => error as Error)
  if (policy instanceof Error)
    return { reasons: [`The relay's policy couldn't be read: ${policy.message}.`], enforced }
  if (live instanceof Error)
    return {
      reasons: [
        ...(await refusals(build, policy)),
        `The live relay's version couldn't be read: ${live.message}.`,
      ],
      enforced,
    }
  return { reasons: await refusals(build, policy, live), enforced }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      build: { type: "string" },
      signature: { type: "string" },
      "public-key": { type: "string" },
    },
  })
  const { build, signature } = values
  if (!build || !signature || !values["public-key"])
    throw new Error("Usage: policy.ts --build <build> --signature <file> --public-key <hex>")
  const key = await publicKey(Buffer.from(values["public-key"], "hex"))
  if (key === undefined) throw new Error("The public key isn't an ECDSA P-256 key.")
  const { reasons, enforced } = await check({
    statement: readFileSync(join(build, "build.statement")),
    signature: readFileSync(signature),
    key,
  })
  for (const reason of reasons)
    console.log(
      `::${enforced ? "error" : "warning"} title=Relay policy::${reason} Phones on the relay ${enforced ? "would" : "may"} refuse this build.`,
    )
  if (reasons.length === 0) console.log("The relay's policy serves this build.")
  if (enforced && reasons.length > 0) process.exit(1)
}
