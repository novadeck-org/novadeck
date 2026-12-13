import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"

import { buildServer, isArchitecture } from "./server.ts"

// `pnpm package:server`: the headless server's tarball for this computer's architecture,
// from what `pnpm build:server` built (the runner's packages, the relay and the page):
//
//   node scripts/package/server/main.ts [--version 1.2.3] [--arch x64|arm64] [--out folder]
//                                       [--repository owner/name] [--relay path]
//
// The relay is built for this computer; another architecture's tarball needs --relay with
// one built for it, in its build's dist folder, with the licence notices its build writes
// beside it. Node's archive is kept in NOVADECK_SERVER_CACHE, else ~/.cache.

const root = resolve(import.meta.dirname, "../../..")

const { values } = parseArgs({
  options: {
    version: { type: "string", default: "0.0.0" },
    arch: { type: "string", default: process.arch },
    out: { type: "string", default: join(root, "dist/server") },
    repository: { type: "string", default: "novadeck-org/novadeck" },
    relay: { type: "string" },
  },
})

const { arch } = values
if (!isArchitecture(arch)) throw new Error(`The server is built for x64 or arm64, not ${arch}`)
if (arch !== process.arch && values.relay === undefined)
  throw new Error(`This computer's relay is ${process.arch}: give --relay, built for ${arch}`)

const tarball = await buildServer({
  root,
  version: values.version,
  arch,
  repository: values.repository,
  out: resolve(values.out),
  cache: process.env.NOVADECK_SERVER_CACHE || join(homedir(), ".cache/novadeck-server"),
  ...(values.relay !== undefined && { relay: resolve(values.relay) }),
})
console.log(tarball)
