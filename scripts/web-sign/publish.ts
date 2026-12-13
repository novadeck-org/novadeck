import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { parseArgs } from "node:util"

import { checked } from "../build-server/web.ts"
import { buildId, publicKey, verified } from "./signature.ts"

// release.yml's Web Publish: the signature Web Sign handed on, written out as `build.sig` for
// the packages to carry beside the build's statement. The job has no key. It writes the file
// only for a signature a phone would take: 64 bytes that verify, with WebCrypto, as the given
// public key's over this build's statement, the build itself being what its manifest says.
//
//   node scripts/web-sign/publish.ts --build <build> --signature <base64> --public-key <hex>
//                                    --out <build.sig>
//
// `--public-key` is the key's SPKI, DER, in hex (in base64 it would hold a line of a PEM private
// key, and GitHub hands no such output on).

/** Why `signature` isn't one to publish for `statement`, in words, or none when it is. */
export const refusal = async (
  statement: Uint8Array,
  signature: Uint8Array,
  spki: Uint8Array,
): Promise<string | undefined> => {
  if (signature.byteLength !== 64)
    return `The signature holds ${signature.byteLength} bytes, not the 64 a browser verifies.`
  const key = await publicKey(spki)
  if (key === undefined) return "The public key isn't an ECDSA P-256 key."
  return (await verified(key, signature, statement))
    ? undefined
    : "The signature isn't that key's over this build's statement."
}

const fail = (why: string): never => {
  console.error(`::error::${why}`)
  process.exit(1)
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      build: { type: "string" },
      signature: { type: "string" },
      "public-key": { type: "string" },
      out: { type: "string" },
    },
  })
  const { build, signature, out } = values
  if (!build || !signature || !values["public-key"] || !out)
    throw new Error(
      "Usage: publish.ts --build <build> --signature <base64> --public-key <hex> --out <file>",
    )
  // The folder, its manifest and its statement agree, as Web Build left them.
  const id = checked(join(build, "web"))
  const statement = readFileSync(join(build, "build.statement"))
  if (id !== buildId(statement)) fail("The build's id isn't its statement's hash.")
  const bytes = Buffer.from(signature, "base64")
  const why = await refusal(statement, bytes, Buffer.from(values["public-key"], "hex"))
  if (why !== undefined) fail(why)
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, bytes)
  console.log(`Build ${id} is signed: ${out}.`)
}
