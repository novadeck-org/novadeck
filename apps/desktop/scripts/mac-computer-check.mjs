// Run against a signed universal app. Never send an open request, even if a check fails.
import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:net"
import { join } from "node:path"
import { promisify } from "node:util"

const contents = join(process.argv[2], "Contents")
const name = "novadeck-computer-use"
const launcher = join(contents, "Resources", "computer-use", name)
const app = join(contents, "Helpers", "Novadeck Computer Use.app")
const helper = join(app, "Contents", "MacOS", name)

for (const [path, executable, id] of [
  [launcher, launcher, name],
  [app, helper, "dev.mzpk.novadeck.computer-use"],
]) {
  execFileSync("codesign", [
    "--verify",
    "--strict",
    `-R=anchor apple generic and identifier "${id}"`,
    path,
  ])
  execFileSync("lipo", [executable, "-verify_arch", "arm64", "x86_64"])
}

// Like a terminal program, this process has neither Novadeck's identity nor the
// launcher's. A crash, timeout, or missing executable doesn't count as refusal.
const refused = async (path, args, message) => {
  await assert.rejects(promisify(execFile)(path, args, { timeout: 5000 }), (error) => {
    assert.equal(error.code, 1)
    assert.equal(error.stdout, "")
    assert.match(error.stderr, message)
    return true
  })
}
const badCaller = /Untrusted computer use connection/
await refused(launcher, [], badCaller)
await refused(helper, [], /Start computer use from Novadeck/)

const directory = await mkdtemp("/tmp/novadeck-refusal-")
const socket = join(directory, "control")
let connected = false
let bytes = 0
const server = createServer((client) => {
  connected = true
  client.on("data", (chunk) => {
    bytes += chunk.length
  })
})
try {
  server.listen(socket)
  await once(server, "listening")
  await refused(helper, ["--connect", socket], badCaller)
  await new Promise((resolve) => server.close(resolve))
  assert.ok(connected, "The helper never attempted to authenticate the socket peer.")
  assert.equal(bytes, 0)
} finally {
  if (server.listening) server.close()
  await rm(directory, { recursive: true, force: true })
}
console.log("The signed computer helper refused all three untrusted launches.")
